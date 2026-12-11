import * as stylex from "@stylexjs/stylex";
import { ConvexError } from "convex/values";
import { toast } from "sonner";
import type { RejectedItem } from "@rumik/domain/repositories";
import { useRejected } from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Button,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@rumik/web-ui";

import { errorMessage } from "@/lib/convex-errors";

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
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "12px",
  },
  name: { color: v5.ink, fontSize: "13px", fontWeight: 600, margin: 0 },
  reason: { color: v5.ink2, fontSize: "12.5px", margin: 0 },
  typed: {
    backgroundColor: v5.col,
    borderRadius: "6px",
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: "12px",
    margin: 0,
    maxHeight: "160px",
    overflow: "auto",
    padding: "8px",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
  actions: { display: "flex", gap: "8px" },
  empty: { color: v5.ink2, fontSize: "12.5px", padding: "0 16px" },
});

const NAMES: Record<string, string> = {
  "issues:updateIssue": "Edit issue",
  "issues:createIssue": "Create issue",
  "issues:archiveIssue": "Archive issue",
};

/** The plain name of a queued function; an unknown one shows its `fn` string. */
export const functionName = (fn: string): string => NAMES[fn] ?? fn;

/** What the member typed, one `field: value` line each, so it can be copied back. */
export function typedText(item: RejectedItem): string {
  const { args } = item;
  const lines: string[] = [];
  const add = (field: string, value: unknown) =>
    lines.push(`${field}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
  if (typeof args.title === "string") add("title", args.title);
  const patch = args.patch;
  if (typeof patch === "object" && patch !== null && !Array.isArray(patch)) {
    for (const [field, value] of Object.entries(patch)) add(field, value);
  }
  return lines.join("\n");
}

/** The reason in plain words: the code's copy, wrapped the way `errorMessage` reads a `ConvexError`. */
export const reasonOf = (item: RejectedItem): string =>
  errorMessage(new ConvexError({ code: item.code, message: item.message }));

/** Changes the server refused, or that were queued for a team the member lost. */
export function RejectedDrawer({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  const { items, dismiss } = useRejected();
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copied");
    } catch {
      toast.error("Could not copy. Select the text instead.");
    }
  };
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right">
        <SheetHeader>
          <SheetTitle>Changes that need attention</SheetTitle>
          <SheetDescription>
            These changes did not reach the server. Copy what you typed before dismissing them.
          </SheetDescription>
        </SheetHeader>
        {items.length === 0 ? (
          <p {...stylex.props(styles.empty)}>Nothing needs attention.</p>
        ) : (
          <ul {...stylex.props(styles.list)}>
            {items.map((item) => {
              const typed = typedText(item);
              return (
                <li key={item.operationId} {...stylex.props(styles.item)}>
                  <p {...stylex.props(styles.name)}>{functionName(item.fn)}</p>
                  <p {...stylex.props(styles.reason)}>{reasonOf(item)}</p>
                  {typed === "" ? null : <pre {...stylex.props(styles.typed)}>{typed}</pre>}
                  <div {...stylex.props(styles.actions)}>
                    {typed === "" ? null : (
                      <Button size="sm" variant="outline" onClick={() => void copy(typed)}>
                        Copy
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void dismiss(item.operationId)}
                    >
                      Dismiss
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
