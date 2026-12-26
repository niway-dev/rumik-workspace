import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { useUiCopy } from "../../lib/copy/context";
import { FEEDBACK_COPY } from "../../lib/copy/feedback";
import type { Localized } from "../../lib/copy/messages";

const styles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    listStyle: "none",
    margin: 0,
    overflowY: "auto",
    padding: "0 16px 16px",
  },
  item: {
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "12px",
  },
  name: { color: v5.ink, fontSize: typeScale.ui, fontWeight: 600, margin: 0 },
  reason: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
  typed: {
    backgroundColor: v5.col,
    borderRadius: radii.chip,
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: typeScale.small,
    margin: 0,
    maxHeight: "160px",
    overflow: "auto",
    padding: "8px",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
  actions: { display: "flex", gap: "8px" },
  empty: { color: v5.ink2, fontSize: typeScale.label, padding: "0 16px" },
  copyError: { color: v5.danger, fontSize: typeScale.small, margin: 0 },
});

/** The slice of a rejected outbox item the drawer reads (`RejectedItem` fits it). */
export type RejectedEntry = {
  operationId: string;
  fn: string;
  args: Record<string, unknown>;
  code: string;
  message: string;
  issueKeys?: string[];
};

type Words = Localized<typeof FEEDBACK_COPY.rejected>;

const NAMES = {
  "issues:updateIssue": "editIssue",
  "issues:createIssue": "createIssue",
  "issues:archiveIssue": "archiveIssue",
  "issues:updateIssues": "editIssues",
  "issues:archiveIssues": "archiveIssues",
  "issues:deleteIssues": "deleteIssues",
  "issues:restoreIssues": "restoreIssues",
  "changesets:createChangeset": "startDraft",
  "changesets:appendChangesetOp": "addToDraft",
} as const satisfies Record<string, keyof Words>;

/** The plain name of a queued function; an unknown one shows its `fn` string. */
export const functionName = (fn: string, words: Words = FEEDBACK_COPY.rejected): string => {
  const key = (NAMES as Partial<Record<string, (typeof NAMES)[keyof typeof NAMES]>>)[fn];
  return key === undefined ? fn : words[key];
};

const MAX_TYPED_DESCRIPTION = 600;

/** The text of a ProseMirror document as plain lines, one per block, cut at a readable length. */
function descriptionText(json: string): string {
  const lines: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const { type, text, content } = node as { type?: string; text?: string; content?: unknown[] };
    if (type === "text" && typeof text === "string") {
      lines[lines.length - 1] = `${lines.at(-1) ?? ""}${text}`;
      return;
    }
    if (type === "hardBreak") {
      lines.push("");
      return;
    }
    const isBlock = type !== "doc" && type !== undefined && type !== "listItem";
    if (isBlock && (content ?? []).some((child) => (child as { type?: string }).type === "text")) {
      lines.push("");
    }
    for (const child of content ?? []) walk(child);
  };
  try {
    lines.push("");
    walk(JSON.parse(json));
  } catch {
    return json.length > MAX_TYPED_DESCRIPTION ? `${json.slice(0, MAX_TYPED_DESCRIPTION)}…` : json;
  }
  const plain = lines
    .filter((line) => line !== "")
    .join("\n")
    .trim();
  return plain.length > MAX_TYPED_DESCRIPTION ? `${plain.slice(0, MAX_TYPED_DESCRIPTION)}…` : plain;
}

/** What the member typed, one `field: value` line each, so it can be copied back. */
export function typedText(item: Pick<RejectedEntry, "args">): string {
  const { args } = item;
  const lines: string[] = [];
  const add = (field: string, value: unknown) =>
    lines.push(`${field}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
  // A description is a ProseMirror document as JSON text: show what was typed, not the JSON.
  const addDescription = (value: unknown) => {
    if (typeof value === "string") add("description", descriptionText(value));
  };
  if (typeof args.title === "string") add("title", args.title);
  addDescription(args.descriptionJson);
  // A draft op carries what was typed in `op.patch`, next to its own bookkeeping.
  const op = args.op;
  const patch =
    args.patch ??
    (typeof op === "object" && op !== null ? (op as Record<string, unknown>).patch : undefined);
  if (typeof patch === "object" && patch !== null && !Array.isArray(patch)) {
    for (const [field, value] of Object.entries(patch)) {
      if (field === "descriptionJson") addDescription(value);
      else add(field, value);
    }
  }
  return lines.join("\n");
}

export type RejectedDrawerProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  items: RejectedEntry[];
  /** The reason in plain words, from the item's code and server message. */
  reasonOf(item: RejectedEntry): string;
  /** Puts the typed text on the clipboard; rejects when it cannot. */
  onCopy(text: string): Promise<void>;
  onDismiss(operationId: string): void | Promise<void>;
};

/** Changes the server refused, or that were queued for a team the member lost. */
export function RejectedDrawer({
  open,
  onOpenChange,
  items,
  reasonOf,
  onCopy,
  onDismiss,
}: RejectedDrawerProps) {
  const words = useUiCopy().feedback.rejected;
  const [copyFailed, setCopyFailed] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (operationId: string, text: string) => {
    try {
      await onCopy(text);
      setCopyFailed(null);
      setCopied(operationId);
    } catch {
      setCopied(null);
      setCopyFailed(operationId);
    }
  };
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right">
        <SheetHeader>
          <SheetTitle>{words.title}</SheetTitle>
          <SheetDescription>{words.description}</SheetDescription>
        </SheetHeader>
        {items.length === 0 ? (
          <p {...stylex.props(styles.empty)}>{words.empty}</p>
        ) : (
          <ul {...stylex.props(styles.list)}>
            {items.map((item) => {
              const typed = typedText(item);
              return (
                <li key={item.operationId} {...stylex.props(styles.item)}>
                  <p {...stylex.props(styles.name)}>{functionName(item.fn, words)}</p>
                  <p {...stylex.props(styles.reason)}>{reasonOf(item)}</p>
                  {item.issueKeys === undefined || item.issueKeys.length === 0 ? null : (
                    <p {...stylex.props(styles.reason)}>{item.issueKeys.join(", ")}</p>
                  )}
                  {typed === "" ? null : <pre {...stylex.props(styles.typed)}>{typed}</pre>}
                  {copyFailed === item.operationId ? (
                    <p role="alert" {...stylex.props(styles.copyError)}>
                      {words.copyFailed}
                    </p>
                  ) : null}
                  <div {...stylex.props(styles.actions)}>
                    {typed === "" ? null : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void copy(item.operationId, typed)}
                      >
                        {copied === item.operationId ? words.copied : words.copy}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void onDismiss(item.operationId)}
                    >
                      {words.dismiss}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </SheetContent>
    </Sheet>
  );
}
