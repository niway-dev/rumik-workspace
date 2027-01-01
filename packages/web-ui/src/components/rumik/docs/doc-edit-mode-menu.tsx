import * as stylex from "@stylexjs/stylex";
import { MoreHorizontal } from "lucide-react";
import { useId, useState } from "react";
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
import { useUiCopy, useUiLocale } from "../../../lib/copy/context";

const styles = stylex.create({
  menu: { maxWidth: "min(320px, calc(100vw - 24px))" },
  option: { display: "flex", flexDirection: "column", gap: "2px", whiteSpace: "normal" },
  hint: { color: v5.ink3, fontSize: typeScale.small },
  reason: { color: v5.ink2, fontSize: typeScale.small, margin: 0, padding: "6px 8px" },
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

export type DocUndoPublishControl = {
  onUndo(): void;
  /** When the option goes away. */
  until: number;
  /** Why it cannot run now; the action is then disabled. */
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

const undoTime = (until: number, locale: string | undefined) =>
  new Intl.DateTimeFormat(locale, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(until);

/**
 * The "Document options" menu: how edits are shared (a shared doc), splitting the doc, undoing its
 * publish and, last, deleting it.
 */
export function DocEditModeMenu({
  editMode,
  split,
  undoPublish,
  remove,
}: {
  editMode?: DocEditModeControl;
  split?: DocSplitControl;
  undoPublish?: DocUndoPublishControl;
  remove?: DocDeleteControl;
}) {
  const copy = useUiCopy().docs.editMode;
  const locale = useUiLocale();
  const hintId = useId();
  const deleteLabels = remove?.labels ?? DELETE_LABELS;
  const [pending, setPending] = useState<DocEditMode | null>(null);
  const modes: { mode: DocEditMode; name: string; hint: string }[] = [
    { mode: "live", name: copy.live, hint: copy.liveHint },
    { mode: "publish", name: copy.publishMode, hint: copy.publishHint },
  ];
  const confirmations: Record<DocEditMode, { title: string; description: string; action: string }> =
    {
      publish: { title: copy.publishTitle, description: copy.publishBody, action: copy.turnOn },
      live: { title: copy.liveTitle, description: copy.liveBody, action: copy.switchToLive },
    };
  const confirmation = pending === null ? null : confirmations[pending];
  // A reason that blocks both the sharing choice and the split is said once, under both.
  const splitReason =
    split?.disabledReason === editMode?.disabledReason ? undefined : split?.disabledReason;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button size="icon-sm" variant="ghost" />}
          aria-label={copy.options}
          title={copy.options}
        >
          <MoreHorizontal size={14} aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" {...stylex.props(styles.menu)}>
          {editMode === undefined ? null : (
            <DropdownMenuGroup>
              <DropdownMenuLabel>{copy.howShared}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={editMode.mode}
                onValueChange={(next) => {
                  if (next !== editMode.mode) setPending(next as DocEditMode);
                }}
              >
                {modes.map((entry) => (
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
                <span>{copy.split}</span>
                <span {...stylex.props(styles.hint)}>{splitReason ?? copy.splitHint}</span>
              </span>
            </DropdownMenuItem>
          )}
          {undoPublish === undefined ? null : (
            <DropdownMenuItem
              disabled={undoPublish.disabledReason !== undefined}
              onClick={() => undoPublish.onUndo()}
            >
              <span {...stylex.props(styles.option)}>
                <span>{copy.undoPublish}</span>
                <span {...stylex.props(styles.hint)}>
                  {undoPublish.disabledReason ??
                    copy.undoPublishHint({ time: undoTime(undoPublish.until, locale) })}
                </span>
              </span>
            </DropdownMenuItem>
          )}
          {editMode?.disabledReason === undefined ? null : (
            <p {...stylex.props(styles.reason)}>{editMode.disabledReason}</p>
          )}
          {remove === undefined ? null : (
            <>
              {editMode === undefined && split === undefined && undoPublish === undefined ? null : (
                <DropdownMenuSeparator />
              )}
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
            <AlertDialogCancel autoFocus>{copy.cancel}</AlertDialogCancel>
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
