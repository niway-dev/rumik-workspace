import * as stylex from "@stylexjs/stylex";
import { ArrowRight } from "lucide-react";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { motion } from "@rumik/tokens/motion.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { dismissDocsTour, useDocsTourDocId, type DocsTourStart } from "../../../lib/docs-tour";
import { useCommandRegistry } from "../command-registry";
import type { DescriptionEditorPort } from "../description-editor-view";

const BOXES = 4;
const NO_BOXES = -1;
const DONE_TITLE = "That is all of Docs.";
const DONE_NOTE = "Write privately, link the work, publish when it is ready.";

/**
 * Skip and Keep this doc remove themselves. When the focus is on the pressed one, it goes to the
 * doc's text, or to its title if the text cannot take it, without scrolling.
 */
function focusDoc(pressed: HTMLElement): void {
  if (pressed.ownerDocument.activeElement !== pressed) return;
  // The nearest ancestor with a text field is the doc column, and that field is its title.
  for (let column = pressed.parentElement; column !== null; column = column.parentElement) {
    const title = column.querySelector("textarea");
    if (title === null) continue;
    const text = column.querySelector<HTMLElement>('[role="textbox"][contenteditable="true"]');
    (text ?? title).focus({ preventScroll: true });
    return;
  }
}

const rise = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(6px)" },
  to: { opacity: 1, transform: "none" },
});

const styles = stylex.create({
  heroBlock: { display: "flex", flexDirection: "column", gap: "10px" },
  hero: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: { default: v5.line2, ":hover": v5.ink3 },
    borderRadius: radii.dialog,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    boxSizing: "border-box",
    color: v5.ink,
    cursor: { default: "pointer", ":disabled": "default" },
    display: "flex",
    flexWrap: "wrap",
    fontFamily: "inherit",
    gap: "18px",
    opacity: { default: 1, ":disabled": 0.5 },
    outlineColor: v5.ink3,
    outlineOffset: "1px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    padding: "20px",
    textAlign: "start",
    width: "100%",
  },
  paper: {
    backgroundColor: v5.bg,
    borderColor: v5.dline,
    borderRadius: radii.control,
    borderStyle: "dashed",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    gap: "6px",
    height: "116px",
    padding: "12px",
    width: "96px",
  },
  bar: { backgroundColor: v5.line2, borderRadius: "2px", display: "block", height: "3px" },
  barTitle: { backgroundColor: v5.ink, height: "5px", width: "60%" },
  barShort: { width: "70%" },
  barLink: { backgroundColor: v5Accent.acc, marginBlockStart: "6px", width: "40%" },
  heroText: {
    display: "flex",
    flexBasis: "220px",
    flexDirection: "column",
    flexGrow: 1,
    gap: "6px",
    minWidth: 0,
  },
  heroTitle: { fontSize: "17px", fontWeight: 600, letterSpacing: "-0.01em" },
  heroNote: { color: v5.ink2, fontSize: typeScale.ui, lineHeight: 1.55 },
  cta: {
    alignItems: "center",
    backgroundColor: v5.cta,
    borderRadius: radii.control,
    color: v5.ctaInk,
    display: "inline-flex",
    fontSize: typeScale.ui,
    fontWeight: 600,
    gap: "8px",
    height: "36px",
    paddingInline: "14px",
    whiteSpace: "nowrap",
  },
  error: { color: v5.danger, fontSize: typeScale.label, margin: 0 },
  strip: {
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    flexWrap: "wrap",
    gap: "10px",
    justifyContent: "flex-end",
    marginBlockEnd: "8px",
  },
  dots: { display: "flex", gap: "4px" },
  dot: { backgroundColor: v5.line2, borderRadius: "2px", height: "4px", width: "18px" },
  dotDone: { backgroundColor: v5.live },
  count: { fontFamily: v5.fontMono, fontSize: typeScale.caption, whiteSpace: "nowrap" },
  srOnly: {
    borderWidth: 0,
    clip: "rect(0 0 0 0)",
    height: "1px",
    margin: "-1px",
    overflow: "hidden",
    padding: 0,
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
  button: {
    borderStyle: "solid",
    boxSizing: "border-box",
    cursor: "pointer",
    fontFamily: "inherit",
    outlineColor: v5.ink3,
    outlineOffset: "1px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    whiteSpace: "nowrap",
  },
  skip: {
    backgroundColor: "transparent",
    borderWidth: 0,
    color: v5.ink2,
    fontSize: typeScale.label,
    padding: 0,
    textDecorationColor: v5.line2,
    textDecorationLine: "underline",
    textUnderlineOffset: "3px",
  },
  card: {
    alignItems: "center",
    animationDuration: motion.itemEnter,
    animationName: { default: rise, [motion.reducedMotion]: "none" },
    animationTimingFunction: motion.easeEnter,
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    // The editor's blank space would leave the card below the fold as the fourth box is ticked.
    bottom: "16px",
    boxShadow: v5.sheen,
    boxSizing: "border-box",
    display: "flex",
    flexWrap: "wrap",
    gap: "14px",
    marginBlockStart: "18px",
    padding: "16px",
    position: "sticky",
    zIndex: 1,
  },
  cardText: {
    display: "flex",
    flexBasis: "220px",
    flexDirection: "column",
    flexGrow: 1,
    gap: "3px",
    minWidth: 0,
  },
  cardTitle: { color: v5.ink, fontSize: typeScale.h3, fontWeight: 600 },
  cardNote: { color: v5.ink2, fontSize: typeScale.ui },
  actions: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "14px" },
  keep: {
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderWidth: "1px",
    color: v5.ink,
    fontSize: typeScale.ui,
    height: "34px",
    paddingInline: "10px",
  },
  own: {
    backgroundColor: v5.cta,
    borderColor: "transparent",
    borderRadius: radii.control,
    borderWidth: "1px",
    color: v5.ctaInk,
    fontSize: typeScale.ui,
    fontWeight: 600,
    height: "36px",
    opacity: { default: 1, ":hover": 0.9 },
    paddingInline: "14px",
  },
});

/** The first card of the zero state: a real doc that shows what Docs does. */
export function DocsTourHero({
  tour,
  offline,
  reasonId,
}: {
  tour: DocsTourStart;
  offline: boolean;
  /** The element that says why nothing can be created offline. */
  reasonId: string;
}) {
  return (
    <div {...stylex.props(styles.heroBlock)}>
      <button
        type="button"
        aria-describedby={offline ? reasonId : undefined}
        disabled={offline || tour.busy}
        onClick={tour.start}
        {...stylex.props(styles.hero)}
      >
        <span aria-hidden {...stylex.props(styles.paper)}>
          <span {...stylex.props(styles.bar, styles.barTitle)} />
          <span {...stylex.props(styles.bar)} />
          <span {...stylex.props(styles.bar)} />
          <span {...stylex.props(styles.bar, styles.barShort)} />
          <span {...stylex.props(styles.bar, styles.barLink)} />
        </span>
        <span {...stylex.props(styles.heroText)}>
          <span {...stylex.props(styles.heroTitle)}>Start with a doc that shows you around</span>
          <span {...stylex.props(styles.heroNote)}>
            A real doc you can edit. Four things to try, about two minutes.
          </span>
        </span>
        <span {...stylex.props(styles.cta)}>
          {tour.busy ? "Opening…" : "Open it"}
          <ArrowRight size={13} aria-hidden />
        </span>
      </button>
      {tour.error === null ? null : (
        <p role="alert" {...stylex.props(styles.error)}>
          {tour.error}
        </p>
      )}
    </div>
  );
}

export type DocsTourProgressProps = {
  workspaceId: string;
  memberId: string | undefined;
  /** The open doc. */
  docId: string;
  /** The editor's port, `null` until it holds the body. */
  port: DescriptionEditorPort | null;
  /** The body revision the editor shows: a reload replaces the text without an update. */
  rev: number | null;
};

/**
 * How many boxes of the live text are ticked, up to four; `null` while the body is not there to
 * count. A primitive, so a keystroke that changes no box renders nothing again.
 */
function useTried(port: DescriptionEditorPort | null, rev: number | null): number | null {
  const subscribe = useCallback(
    (listener: () => void) => port?.onUpdate(listener) ?? (() => undefined),
    [port],
  );
  return useSyncExternalStore(
    subscribe,
    () => {
      // Revision 0 is a doc with no stored body: an empty editor, not a doc with no box.
      if (port === null || !rev) return null;
      let boxes = 0;
      let ticked = 0;
      port.getState().doc.descendants((node) => {
        if (node.type.name !== "taskItem") return;
        boxes += 1;
        if (node.attrs.checked) ticked += 1;
      });
      return boxes === 0 ? NO_BOXES : Math.min(ticked, BOXES);
    },
    () => null,
  );
}

/** The progress of the tour, above its doc. Renders nothing for any other doc. */
export function DocsTourStrip(props: DocsTourProgressProps) {
  const tourDocId = useDocsTourDocId(props.workspaceId, props.memberId);
  if (props.memberId === undefined || tourDocId !== props.docId) return null;
  return <Strip {...props} memberId={props.memberId} />;
}

function Strip({ workspaceId, memberId, port, rev }: DocsTourProgressProps & { memberId: string }) {
  const tried = useTried(port, rev);
  useEffect(() => {
    if (tried === NO_BOXES) dismissDocsTour(workspaceId, memberId);
  }, [tried, workspaceId, memberId]);
  // Only a count that reached four here is news: a doc opened at four announces no card.
  const [wasShort, setWasShort] = useState(false);
  if (!wasShort && tried !== null && tried !== NO_BOXES && tried < BOXES) setWasShort(true);
  if (tried === null || tried === NO_BOXES) return null;
  return (
    <div {...stylex.props(styles.strip)}>
      <span aria-hidden {...stylex.props(styles.dots)}>
        {Array.from({ length: BOXES }, (_, index) => (
          <span key={index} {...stylex.props(styles.dot, index < tried && styles.dotDone)} />
        ))}
      </span>
      <span role="status" {...stylex.props(styles.count)}>
        {tried} of {BOXES}
        <span {...stylex.props(styles.srOnly)}>
          {wasShort && tried === BOXES ? ` tried. ${DONE_TITLE} ${DONE_NOTE}` : " tried"}
        </span>
      </span>
      <button
        type="button"
        aria-label="Skip the tour"
        onClick={(event) => {
          focusDoc(event.currentTarget);
          dismissDocsTour(workspaceId, memberId);
        }}
        {...stylex.props(styles.button, styles.skip)}
      >
        Skip
      </button>
    </div>
  );
}

/** What the tour doc says once all four boxes are ticked, under its text. */
export function DocsTourDone(props: DocsTourProgressProps) {
  const tourDocId = useDocsTourDocId(props.workspaceId, props.memberId);
  if (props.memberId === undefined || tourDocId !== props.docId) return null;
  return <Done {...props} memberId={props.memberId} />;
}

function Done({ workspaceId, memberId, port, rev }: DocsTourProgressProps & { memberId: string }) {
  const registry = useCommandRegistry();
  if (useTried(port, rev) !== BOXES) return null;
  return (
    <div {...stylex.props(styles.card)}>
      <span {...stylex.props(styles.cardText)}>
        <span {...stylex.props(styles.cardTitle)}>{DONE_TITLE}</span>
        <span {...stylex.props(styles.cardNote)}>{DONE_NOTE}</span>
      </span>
      <span {...stylex.props(styles.actions)}>
        <button
          type="button"
          onClick={(event) => {
            focusDoc(event.currentTarget);
            dismissDocsTour(workspaceId, memberId);
          }}
          {...stylex.props(styles.button, styles.keep)}
        >
          Keep this doc
        </button>
        <button
          type="button"
          onClick={() => void registry?.request("new-doc", { wait: false })}
          {...stylex.props(styles.button, styles.own)}
        >
          Write your own
        </button>
      </span>
    </div>
  );
}
