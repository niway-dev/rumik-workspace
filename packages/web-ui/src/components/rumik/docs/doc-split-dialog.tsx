import * as stylex from "@stylexjs/stylex";
import { SPLIT_MAX_SECTIONS, SPLIT_MIN_SECTIONS } from "@rumik/domain/docs";
import { useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";

export type DocSplitDialogSection = {
  from: number;
  to: number;
  heading: string;
  title: string;
  /** It names an image or a file, so it cannot be chosen. */
  hasFile: boolean;
};

export type DocSplitDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Undefined while the doc is being read, or when there is nothing to choose. */
  sections?: readonly DocSplitDialogSection[];
  /** Why it cannot split, or what to look at before trying again. */
  problem?: string;
  hasComments: boolean;
  /** The doc is shared with other teams, which the new documents are not. */
  shared: boolean;
  busy: boolean;
  onSplit(chosen: { from: number; to: number; heading: string; title: string }[]): void;
};

const styles = stylex.create({
  content: {
    display: "flex",
    flexDirection: "column",
    maxHeight: "calc(100dvh - 32px)",
    maxWidth: {
      "@media (min-width: 640px)": "32rem",
      default: "calc(100% - 2rem)",
    },
  },
  note: { color: v5.ink2, fontSize: typeScale.ui, margin: 0 },
  problem: { color: v5.danger, fontSize: typeScale.ui, margin: 0 },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    listStyleType: "none",
    margin: 0,
    minHeight: 0,
    overflowY: "auto",
    // Room for the focus ring, which the scroller would clip.
    padding: "4px",
  },
  row: { display: "flex", flexDirection: "column", gap: "4px" },
  line: { alignItems: "center", display: "flex", gap: "10px" },
  field: { flex: "1 1 auto", minWidth: 0 },
  refusal: { color: v5.danger, fontSize: typeScale.small, margin: 0, paddingInlineStart: "26px" },
});

type Choice = { of: DocSplitDialogProps["sections"]; checked: boolean[]; titles: string[] };

const choiceOf = (of: DocSplitDialogProps["sections"]): Choice => ({
  of,
  checked: (of ?? []).map((_, index) => index < SPLIT_MAX_SECTIONS),
  titles: (of ?? []).map((section) => section.title),
});

/** "Split into documents": which sections become documents, and their titles. */
export function DocSplitDialog({
  open,
  onOpenChange,
  sections,
  problem,
  hasComments,
  shared,
  busy,
  onSplit,
}: DocSplitDialogProps) {
  const [choice, setChoice] = useState(() => choiceOf(sections));
  if (choice.of !== sections) setChoice(choiceOf(sections));

  const rows = sections ?? [];
  const chosen = rows.flatMap((section, index) =>
    choice.checked[index] === true
      ? [
          {
            section,
            title: choice.titles[index] ?? section.title,
          },
        ]
      : [],
  );
  const count = chosen.length;
  const countProblem =
    count < SPLIT_MIN_SECTIONS
      ? `Choose at least ${SPLIT_MIN_SECTIONS} sections.`
      : count > SPLIT_MAX_SECTIONS
        ? `Choose at most ${SPLIT_MAX_SECTIONS} sections.`
        : null;
  const blocked = countProblem !== null || chosen.some((entry) => entry.section.hasFile);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent style={styles.content}>
        <DialogHeader>
          <DialogTitle>Split into documents</DialogTitle>
          <DialogDescription>
            The original keeps its introduction and links to each new document.
          </DialogDescription>
        </DialogHeader>
        {hasComments ? <p {...stylex.props(styles.note)}>Comments stay on the original.</p> : null}
        {shared ? (
          <p {...stylex.props(styles.note)}>
            Teams this doc is shared with will not see the new documents.
          </p>
        ) : null}
        {sections === undefined && problem === undefined ? (
          <p role="status" {...stylex.props(styles.note)}>
            Reading the doc…
          </p>
        ) : null}
        {sections === undefined ? null : (
          <ul aria-label="New documents" {...stylex.props(styles.list)}>
            {rows.map((section, index) => {
              const checked = choice.checked[index] === true;
              const refused = checked && section.hasFile;
              const refusalId = `doc-split-file-${index}`;
              const name = section.heading || section.title;
              return (
                <li key={section.from} {...stylex.props(styles.row)}>
                  <div {...stylex.props(styles.line)}>
                    <Checkbox
                      checked={checked}
                      disabled={busy}
                      aria-label={`Include section ${index + 1}: ${name}`}
                      {...(refused ? { "aria-describedby": refusalId } : {})}
                      onCheckedChange={(next) =>
                        setChoice((current) => ({
                          ...current,
                          checked: current.checked.map((value, at) =>
                            at === index ? next === true : value,
                          ),
                        }))
                      }
                    />
                    <span {...stylex.props(styles.field)}>
                      <Input
                        aria-label={`Title of new document ${index + 1}`}
                        value={choice.titles[index] ?? ""}
                        placeholder={`Untitled section ${index + 1}`}
                        disabled={busy || !checked}
                        onChange={(event) => {
                          const title = event.target.value;
                          setChoice((current) => ({
                            ...current,
                            titles: current.titles.map((value, at) =>
                              at === index ? title : value,
                            ),
                          }));
                        }}
                      />
                    </span>
                  </div>
                  {refused ? (
                    <p id={refusalId} {...stylex.props(styles.refusal)}>
                      “{name}” has an image or file, which cannot move to another doc yet. Uncheck
                      it to split the rest.
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {sections === undefined ? null : (
          <p {...stylex.props(styles.note)}>Unchecked sections stay in the original.</p>
        )}
        {problem === undefined ? null : (
          <p role="alert" {...stylex.props(styles.problem)}>
            {problem}
          </p>
        )}
        {sections !== undefined && countProblem !== null ? (
          <p role="status" {...stylex.props(styles.problem)}>
            {countProblem}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {sections === undefined ? null : (
            <Button
              size="sm"
              disabled={blocked || busy}
              onClick={() =>
                onSplit(
                  chosen.map(({ section: { from, to, heading }, title }) => ({
                    from,
                    to,
                    heading,
                    title,
                  })),
                )
              }
            >
              {busy ? "Splitting…" : `Split into ${count} document${count === 1 ? "" : "s"}`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
