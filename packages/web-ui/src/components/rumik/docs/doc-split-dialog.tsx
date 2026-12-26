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
import { useUiCopy } from "../../../lib/copy/context";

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
  const copy = useUiCopy().docs.split;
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
      ? copy.atLeast({ count: SPLIT_MIN_SECTIONS })
      : count > SPLIT_MAX_SECTIONS
        ? copy.atMost({ count: SPLIT_MAX_SECTIONS })
        : null;
  const blocked = countProblem !== null || chosen.some((entry) => entry.section.hasFile);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent style={styles.content}>
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.note}</DialogDescription>
        </DialogHeader>
        {hasComments ? <p {...stylex.props(styles.note)}>{copy.comments}</p> : null}
        {shared ? <p {...stylex.props(styles.note)}>{copy.shared}</p> : null}
        {sections === undefined && problem === undefined ? (
          <p role="status" {...stylex.props(styles.note)}>
            {copy.reading}
          </p>
        ) : null}
        {sections === undefined ? null : (
          <ul aria-label={copy.newDocs} {...stylex.props(styles.list)}>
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
                      aria-label={copy.include({ number: index + 1, name })}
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
                        aria-label={copy.newTitle({ number: index + 1 })}
                        value={choice.titles[index] ?? ""}
                        placeholder={copy.untitledSection({ number: index + 1 })}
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
            {copy.cancel}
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
              {busy ? copy.splitting : copy.splitInto({ count })}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
