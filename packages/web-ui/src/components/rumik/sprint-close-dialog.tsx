"use client";

import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { colors } from "@/lib/tokens.stylex";
import { useId, useState } from "react";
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

const styles = stylex.create({
  // The dialog renders in a portal outside the v5 theme scope, so its content takes the shared
  // `colors` tokens, like the alert dialog's own text, not `v5`.
  choice: {
    borderStyle: "none",
    borderWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    margin: 0,
    minInlineSize: 0,
    padding: 0,
  },
  choiceLegend: {
    color: colors.mutedForeground,
    fontSize: typeScale.label,
    marginBottom: "8px",
    padding: 0,
  },
  choiceOption: {
    alignItems: "center",
    color: colors.foreground,
    cursor: "pointer",
    display: "flex",
    fontSize: typeScale.ui,
    gap: "8px",
  },
  dialogNote: { color: colors.mutedForeground, fontSize: typeScale.label, margin: 0 },
});

/** Where a closed sprint's unfinished issues go: the next open sprint, or no sprint. */
export type SprintCarryTo = "next" | "none";

/** What the dialog needs to know about the sprint being closed. */
export type SprintCloseTarget = {
  id: string;
  /** `Sprint 12`, or `Sprint 12: Hardening`. */
  label: string;
  /** Issues that are not done or canceled: the ones a close moves out of the sprint. */
  unfinishedCount: number;
  /** The open sprint that follows this one, where its unfinished issues would go. */
  nextLabel: string | null;
};

export type SprintCloseCopy = {
  cancel: string;
  closeTitle: (label: string) => string;
  /** What closing does: how many issues leave the sprint, and that finished ones stay. */
  closeBody: (label: string, unfinishedCount: number) => string;
  /** The legend of the choice between the next sprint and no sprint. */
  closeChoice: string;
  carryNext: (nextLabel: string) => string;
  carryNone: string;
  /** Shown instead of the choice when no later open sprint exists. */
  carryNoNext: string;
  closeConfirm: string;
};

export type SprintCloseDialogProps = {
  /** The sprint being closed; `null` keeps the dialog shut. */
  sprint: SprintCloseTarget | null;
  busy?: boolean;
  copy: SprintCloseCopy;
  /** `carryTo` is what the member chose: `"next"` only when a later open sprint exists. */
  onConfirm(id: string, carryTo: SprintCarryTo): void;
  onCancel(): void;
};

/**
 * The confirmation that closing a sprint asks first, because it moves issues: it counts the
 * unfinished ones and, when a later open sprint exists, offers moving them there (the default) or
 * to no sprint. The Sprints screen and the Calendar both open it, so the two cannot drift.
 */
export function SprintCloseDialog({
  sprint,
  busy = false,
  copy,
  onConfirm,
  onCancel,
}: SprintCloseDialogProps) {
  const [carryTo, setCarryTo] = useState<SprintCarryTo>("next");
  // A new sprint starts from the default choice, not from the last sprint's.
  const [seen, setSeen] = useState<string | null>(null);
  if ((sprint?.id ?? null) !== seen) {
    setSeen(sprint?.id ?? null);
    setCarryTo("next");
  }
  const choiceName = useId();
  return (
    <AlertDialog open={sprint !== null} onOpenChange={(open) => (open ? undefined : onCancel())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {sprint === null ? "" : copy.closeTitle(sprint.label)}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {sprint === null ? "" : copy.closeBody(sprint.label, sprint.unfinishedCount)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {sprint === null ? null : sprint.nextLabel === null ? (
          <p {...stylex.props(styles.dialogNote)}>{copy.carryNoNext}</p>
        ) : (
          <fieldset {...stylex.props(styles.choice)}>
            <legend {...stylex.props(styles.choiceLegend)}>{copy.closeChoice}</legend>
            <label {...stylex.props(styles.choiceOption)}>
              <input
                type="radio"
                name={choiceName}
                checked={carryTo === "next"}
                onChange={() => setCarryTo("next")}
              />
              {copy.carryNext(sprint.nextLabel)}
            </label>
            <label {...stylex.props(styles.choiceOption)}>
              <input
                type="radio"
                name={choiceName}
                checked={carryTo === "none"}
                onChange={() => setCarryTo("none")}
              />
              {copy.carryNone}
            </label>
          </fieldset>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>{copy.cancel}</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            onClick={() => {
              if (sprint !== null) {
                onConfirm(sprint.id, sprint.nextLabel === null ? "none" : carryTo);
              }
            }}
          >
            {copy.closeConfirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
