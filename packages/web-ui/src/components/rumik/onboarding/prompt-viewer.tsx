import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { Button } from "../../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../ui/dialog";
import { ICONS, Icon } from "./flow-ui";

const PEEK_LINES = 4;

const styles = stylex.create({
  box: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    minWidth: 0,
    padding: "10px 12px",
  },
  peekWrap: { position: "relative" },
  peek: {
    color: v5.ink2,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    lineHeight: 1.6,
    margin: 0,
    maxHeight: "4.8em",
    overflow: "hidden",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  fade: {
    backgroundImage: `linear-gradient(to bottom, transparent, ${v5.chip})`,
    bottom: 0,
    height: "1.8em",
    left: 0,
    pointerEvents: "none",
    position: "absolute",
    right: 0,
  },
  meta: { color: v5.ink3, fontSize: typeScale.small },
  actions: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  dialog: {
    gridTemplateColumns: "minmax(0, 1fr)",
    // Header and footer keep their height; the prompt takes what is left and scrolls inside it.
    gridTemplateRows: "auto minmax(0, 1fr) auto",
    maxHeight: "calc(100dvh - 2rem)",
    maxWidth: {
      "@media (min-width: 768px)": "46rem",
      default: "calc(100% - 2rem)",
    },
    overflow: "hidden",
  },
  full: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: typeScale.label,
    lineHeight: 1.65,
    margin: 0,
    maxHeight: "min(60dvh, 34rem)",
    minWidth: 0,
    overflow: "auto",
    overflowWrap: "anywhere",
    padding: "14px 16px",
    whiteSpace: "pre-wrap",
  },
});

/**
 * A long, copy-ready prompt kept out of the way: a few-line peek, a Copy button, and a View button
 * that opens the whole text in a roomy dialog so it can be read before it is pasted anywhere.
 */
export function PromptViewer({
  text,
  title,
  description,
  copyLabel = "Copy prompt",
}: {
  text: string;
  title: string;
  description: string;
  copyLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const resetTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(resetTimer.current), []);
  const lines = text.split("\n");
  const peek = lines.slice(0, PEEK_LINES).join("\n");

  const copy = () => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        window.clearTimeout(resetTimer.current);
        resetTimer.current = window.setTimeout(() => setCopied(false), 1600);
      },
      () => undefined,
    );
  };

  return (
    <div {...stylex.props(styles.box)}>
      <div {...stylex.props(styles.peekWrap)}>
        <pre aria-hidden="true" {...stylex.props(styles.peek)}>
          {peek}
        </pre>
        <span aria-hidden="true" {...stylex.props(styles.fade)} />
      </div>
      <div {...stylex.props(styles.actions)}>
        <Button type="button" variant="outline" size="sm" onClick={copy}>
          {copied ? "Copied" : copyLabel}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)}>
          <Icon d={ICONS.external} size={12} />
          View prompt
        </Button>
        <span {...stylex.props(styles.meta)}>{lines.length} lines</span>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent style={styles.dialog}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll area needs keyboard focus. */}
          <pre tabIndex={0} aria-label="Full prompt text" {...stylex.props(styles.full)}>
            {text}
          </pre>
          <DialogFooter>
            <Button type="button" size="sm" onClick={copy}>
              {copied ? "Copied" : copyLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
