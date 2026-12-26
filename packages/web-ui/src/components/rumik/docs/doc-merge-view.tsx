import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Pencil,
  Trash2,
  Undo2,
  Users,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import type { Block, ConflictReason, StableOrigin } from "@rumik/domain/docs";
import { matchSingleKeyShortcut, type ShortcutRef } from "@rumik/domain/shortcuts";
import { markdownToBlocks } from "@rumik/markdown";
import { fieldText, typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { currentOs, isShortcutSuppressed } from "../../../lib/shortcuts";
import { Button } from "../../ui/button";
import { Textarea } from "../../ui/textarea";
import { readingRootStyle, useReadingAttributes } from "../reading-root";
import { DocBlocksView, type DocBlocksAttachments } from "./doc-blocks-view";
import { useUiCopy } from "../../../lib/copy/context";
import type { DOCS_COPY } from "../../../lib/copy/docs";
import type { Localized } from "../../../lib/copy/messages";

const NARROW = "@container (max-width: 560px)";

const styles = stylex.create({
  root: {
    backgroundColor: v5.bg,
    boxSizing: "border-box",
    color: v5.ink,
    containerType: "inline-size",
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
    outline: "none",
    position: "relative",
  },
  bar: {
    alignItems: "center",
    backgroundColor: v5.bg,
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flex: "none",
    flexWrap: "wrap",
    gap: "8px",
    minHeight: "44px",
    paddingBlock: "6px",
    paddingInline: "16px",
    position: "sticky",
    top: 0,
    zIndex: layers.raised,
  },
  crumb: {
    color: v5.ink3,
    flex: "1 1 160px",
    fontSize: typeScale.label,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  crumbTitle: {
    color: v5.ink,
    fontWeight: 500,
  },
  barActions: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
  },
  pill: {
    alignItems: "center",
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "inline-flex",
    fontSize: typeScale.small,
    gap: "5px",
    paddingBlock: "2px",
    paddingInline: "8px",
    whiteSpace: "nowrap",
  },
  pillDone: {
    borderColor: v5.pub,
    color: v5.pub,
  },
  kbd: {
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    lineHeight: 1.3,
    marginLeft: "4px",
    paddingBlock: 0,
    paddingInline: "4px",
  },
  publishBtn: {
    backgroundColor: v5.pub,
    borderColor: v5.pub,
    borderRadius: radii.chip,
    color: v5.pubInk,
    fontWeight: 600,
  },
  secondaryBtn: {
    backgroundColor: { ":hover": v5.hov, default: v5.surf },
    borderColor: v5.line2,
    borderRadius: radii.chip,
    color: v5.ink,
  },
  scroll: {
    boxSizing: "border-box",
    flex: "1 1 auto",
    minHeight: 0,
    overflowY: "auto",
  },
  banner: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.dline,
    borderRadius: radii.card,
    borderStyle: "dashed",
    borderWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px 14px",
    marginInline: "auto",
    marginTop: "14px",
    maxWidth: "680px",
    paddingBlock: "10px",
    paddingInline: "14px",
  },
  bannerDanger: {
    borderColor: v5.danger,
  },
  bannerText: {
    color: v5.ink,
    flex: "1 1 240px",
    fontSize: typeScale.ui,
    margin: 0,
  },
  doc: {
    boxSizing: "border-box",
    marginInline: "auto",
    maxWidth: "680px",
    paddingBlock: "24px 72px",
    paddingInline: {
      default: "28px",
      [NARROW]: "18px",
    },
  },
  docHeading: {
    color: v5.ink,
    fontSize: typeScale.h1,
    fontWeight: 600,
    letterSpacing: "-0.01em",
    lineHeight: 1.25,
    margin: "0 0 14px",
  },
  intro: {
    color: v5.ink2,
    fontSize: typeScale.ui,
    lineHeight: 1.45,
    margin: "0 0 18px",
  },
  stableUnchanged: {
    marginBlock: "10px",
  },
  auto: {
    borderLeftStyle: "solid",
    borderLeftWidth: "2px",
    marginBlock: "12px",
    marginLeft: {
      default: "-14px",
      [NARROW]: "0px",
    },
    paddingLeft: "12px",
  },
  autoMine: {
    borderLeftColor: v5.pub,
  },
  autoTheirs: {
    borderLeftColor: v5Accent.acc,
  },
  autoLabel: {
    alignItems: "center",
    display: "inline-flex",
    fontSize: typeScale.small,
    fontWeight: 500,
    gap: "5px",
    marginBottom: "4px",
  },
  autoLabelMine: {
    color: v5.pub,
  },
  autoLabelTheirs: {
    color: v5Accent.acc,
  },
  deletedWrap: {
    marginBlock: "10px",
    marginLeft: {
      default: "-14px",
      [NARROW]: "0px",
    },
    paddingLeft: "12px",
    borderLeftColor: v5.line2,
    borderLeftStyle: "dashed",
    borderLeftWidth: "2px",
  },
  deletedToggle: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink3,
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: typeScale.small,
    gap: "5px",
    paddingBlock: "4px",
    paddingInline: "6px",
  },
  deletedBody: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    marginTop: "6px",
    opacity: 0.85,
    paddingBlock: "8px",
    paddingInline: "12px",
    textDecorationLine: "line-through",
  },
  cf: {
    backgroundColor: v5.surf,
    borderColor: v5.dline,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    marginBlock: "14px 20px",
    marginInline: {
      default: "-14px",
      [NARROW]: "0px",
    },
    outlineColor: "transparent",
    outlineOffset: "0px",
    outlineStyle: "solid",
    outlineWidth: "1px",
    paddingBlock: "12px",
    paddingInline: "13px",
  },
  cfActive: {
    borderColor: v5.dink,
    outlineColor: v5.dink,
  },
  cfDone: {
    alignItems: "flex-start",
    backgroundColor: "transparent",
    borderBottomWidth: 0,
    borderLeftColor: v5.pub,
    borderLeftStyle: "solid",
    borderLeftWidth: "2px",
    borderRadius: 0,
    borderRightWidth: 0,
    borderTopWidth: 0,
    display: "flex",
    gap: "12px",
    marginBlock: "12px 16px",
    marginLeft: {
      default: "-14px",
      [NARROW]: "0px",
    },
    marginRight: 0,
    outlineWidth: 0,
    paddingBlock: "2px",
    paddingLeft: "12px",
    paddingRight: 0,
  },
  cfDoneBody: {
    flex: "1 1 auto",
    minWidth: 0,
  },
  cfDoneLabel: {
    alignItems: "center",
    color: v5.pub,
    display: "inline-flex",
    fontSize: typeScale.small,
    fontWeight: 500,
    gap: "5px",
    margin: "0 0 4px",
  },
  cfHeader: {
    alignItems: "center",
    color: v5.dink,
    display: "flex",
    fontSize: typeScale.ui,
    fontWeight: 600,
    gap: "6px",
    margin: "0 0 10px",
  },
  two: {
    display: "grid",
    gap: "8px",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [NARROW]: "1fr",
    },
  },
  opt: {
    alignItems: "stretch",
    backgroundColor: v5.bg,
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    fontFamily: "inherit",
    minWidth: 0,
    paddingBlock: "10px",
    paddingInline: "11px",
    textAlign: "left",
  },
  optInteractive: {
    backgroundColor: { ":hover": v5Accent.accSoft, default: v5.bg },
    borderColor: { ":hover": v5Accent.acc, default: v5.line2 },
  },
  optDisabled: {
    cursor: "default",
    opacity: 0.72,
  },
  optHeader: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    flexWrap: "wrap",
    fontSize: typeScale.small,
    gap: "6px 8px",
    justifyContent: "space-between",
    marginBottom: "8px",
    width: "100%",
  },
  optTitle: {
    color: v5.ink2,
    fontSize: typeScale.small,
    fontWeight: 500,
  },
  keepBtn: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: v5.surf },
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: { ":disabled": "not-allowed", default: "pointer" },
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: typeScale.small,
    fontWeight: 500,
    gap: "2px",
    lineHeight: 1.3,
    opacity: { ":disabled": 0.5, default: 1 },
    paddingBlock: "3px",
    paddingInline: "7px",
    whiteSpace: "nowrap",
  },
  optContent: {
    color: v5.ink,
    minWidth: 0,
    width: "100%",
  },
  preFallback: {
    margin: 0,
    whiteSpace: "pre-wrap",
  },
  deleteCard: {
    alignItems: "center",
    color: v5.danger,
    display: "inline-flex",
    fontSize: typeScale.ui,
    fontStyle: "italic",
    gap: "6px",
    paddingBlock: "4px",
  },
  deletedChosen: {
    alignItems: "center",
    color: v5.ink3,
    display: "inline-flex",
    fontSize: typeScale.ui,
    fontStyle: "italic",
    gap: "6px",
  },
  before: {
    color: v5.ink3,
    fontSize: typeScale.label,
    marginBlock: "9px 8px",
  },
  actions: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
    marginTop: "8px",
  },
  editLabel: {
    color: v5.ink2,
    display: "block",
    fontSize: typeScale.label,
    marginBottom: "6px",
  },
  textarea: {
    backgroundColor: v5.bg,
    fontSize: { default: typeScale.body, "@media (pointer: coarse)": fieldText.touch },
    lineHeight: 1.5,
    minHeight: "84px",
    paddingBlock: "9px",
    paddingInline: "11px",
    resize: "vertical",
  },
  error: {
    color: v5.danger,
    fontSize: typeScale.label,
    margin: "8px 0 0",
  },
  aiPanel: {
    backgroundColor: v5.agentBg,
    borderColor: v5.agent,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    marginTop: "10px",
    paddingBlock: "9px",
    paddingInline: "11px",
  },
  aiTitle: {
    color: v5.agent,
    fontSize: typeScale.small,
    fontWeight: 600,
    margin: 0,
  },
  aiSummary: {
    color: v5.ink2,
    fontSize: typeScale.label,
    margin: 0,
  },
  aiPreview: {
    backgroundColor: v5.bg,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    paddingBlock: "8px",
    paddingInline: "10px",
  },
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
});

export type ConflictReasonKind = ConflictReason;

const INTERACTIVE_SELECTOR =
  "a, button, input, textarea, select, video, audio, summary, details, [role='button'], [role='link']";

const MERGE_SHORTCUT_KEYS: readonly ShortcutRef[] = [
  "mergeChoosePublished",
  "mergeChooseMine",
  "mergeChooseBoth",
  "mergeWriteOwn",
  "mergeNext",
  "mergePrevious",
  "mergeUndo",
];

export type DocMergeHunk =
  | {
      kind: "stable";
      key: string;
      origin: StableOrigin;
      blocks: Block[];
      deleted?: Block[];
    }
  | {
      kind: "conflict";
      id: number;
      reason: ConflictReasonKind;
      base: string;
      mine: string;
      theirs: string;
      baseBlocks: Block[];
      mineBlocks: Block[];
      theirsBlocks: Block[];
    };

export type DocMergeResolution = {
  source: "mine" | "theirs" | "both" | "edited" | "ade";
  text: string;
  blocks?: Block[];
};

export type DocMergeProposal =
  | { status: "running" }
  | { status: "error"; message: string }
  | { status: "ready"; summary: [string, string]; text: string };

export type DocMergeLabels = {
  mineTitle: string;
  theirsTitle: string;
  autoMineLabel: string;
  autoTheirsLabel: string;
  autoBothLabel: string;
  deletedMineLabel: string;
  deletedTheirsLabel: string;
  deletedBothLabel: string;
  reasonLabels: Record<ConflictReasonKind, string>;
  discardLabel: string;
  discardConfirmMessage: string;
  intro: string;
};

export type DocMergeViewProps = {
  title?: string;
  hunks: DocMergeHunk[];
  resolutions: Record<number, DocMergeResolution>;
  onResolve(id: number, resolution: DocMergeResolution): void;
  onClearResolution(id: number): void;
  errors?: Record<number, string>;
  resolver?: {
    label: string;
    proposals: Record<number, DocMergeProposal>;
    onRun(id: number): void;
  };
  attachments?: DocBlocksAttachments;
  publishing?: boolean;
  publishError?: string;
  onPublish(): void;
  onDiscardDraft?(): void;
  onClose?(): void;
  labels: DocMergeLabels;
};

type UndoEntry = { id: number; previous: DocMergeResolution | undefined };

function safeMarkdownBlocks(text: string): Block[] | null {
  if (text.trim() === "") return [];
  try {
    return markdownToBlocks(text) as Block[];
  } catch {
    return null;
  }
}

function previewTextOfBlocks(blocks: readonly Block[]): string {
  const parts: string[] = [];
  const walk = (node: Record<string, unknown>) => {
    if (typeof node.text === "string") parts.push(node.text);
    if (Array.isArray(node.content)) {
      for (const child of node.content) {
        if (child !== null && typeof child === "object") walk(child as Record<string, unknown>);
      }
    }
  };
  for (const block of blocks) walk(block);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function chosenBlocksOf(
  hunk: Extract<DocMergeHunk, { kind: "conflict" }>,
  resolution: DocMergeResolution,
): Block[] | null {
  if (resolution.source === "theirs") return hunk.theirsBlocks;
  if (resolution.source === "mine") return hunk.mineBlocks;
  if (resolution.source === "both") return [...hunk.theirsBlocks, ...hunk.mineBlocks];
  if (resolution.blocks !== undefined) return resolution.blocks;
  return safeMarkdownBlocks(resolution.text);
}

function chosenLabelOf(
  source: DocMergeResolution["source"],
  mineTitle: string,
  words: Localized<typeof DOCS_COPY.merge>,
): string {
  if (source === "theirs") return words.keptTheirs;
  if (source === "mine") return words.keptMine({ title: mineTitle.toLowerCase() });
  if (source === "both") return words.keptBoth;
  if (source === "ade") return words.keptAi;
  return words.keptCustom;
}

function DeletedStableHunk({
  origin,
  deleted,
  label,
  attachments,
}: {
  origin: StableOrigin;
  deleted: readonly Block[];
  label: string;
  attachments: DocBlocksAttachments | undefined;
}) {
  const copy = useUiCopy().docs.merge;
  const [expanded, setExpanded] = useState(false);
  const count = deleted.length;
  return (
    <div data-merge-deleted={origin} {...stylex.props(styles.deletedWrap)}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        {...stylex.props(styles.deletedToggle)}
      >
        {expanded ? (
          <ChevronDown size={13} aria-hidden="true" />
        ) : (
          <ChevronRight size={13} aria-hidden="true" />
        )}
        <Trash2 size={12} aria-hidden="true" />
        <span>
          {label} ({copy.blocks({ count })})
        </span>
      </button>
      {expanded ? (
        <div {...stylex.props(styles.deletedBody)}>
          <DocBlocksView blocks={deleted} attachments={attachments} />
        </div>
      ) : null}
    </div>
  );
}

function ChoiceCard({
  title,
  keyHint,
  disabled,
  onSelect,
  children,
}: {
  title: string;
  keyHint: "1" | "2";
  disabled: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  const copy = useUiCopy().docs.merge;
  const startedInteractiveRef = useRef(false);

  const handleMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    startedInteractiveRef.current = target?.closest(INTERACTIVE_SELECTOR) !== null;
  };

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const startedInteractive = startedInteractiveRef.current;
    startedInteractiveRef.current = false;
    if (disabled || startedInteractive) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(INTERACTIVE_SELECTOR) !== null) return;
    const selection = window.getSelection?.();
    if (selection !== null && selection !== undefined && selection.toString().length > 0) return;
    onSelect();
  };

  return (
    <div
      role="presentation"
      onMouseDown={handleMouseDown}
      onClick={handleClick}
      {...stylex.props(styles.opt, disabled ? styles.optDisabled : styles.optInteractive)}
    >
      <div {...stylex.props(styles.optHeader)}>
        <span {...stylex.props(styles.optTitle)}>{title}</span>
        <button
          type="button"
          disabled={disabled}
          aria-label={copy.keepAria({ title: title.toLowerCase() })}
          onClick={(event) => {
            event.stopPropagation();
            onSelect();
          }}
          {...stylex.props(styles.keepBtn)}
        >
          {copy.keepVersion}
          <kbd aria-hidden="true" {...stylex.props(styles.kbd)}>
            {keyHint}
          </kbd>
        </button>
      </div>
      <div {...stylex.props(styles.optContent)}>{children}</div>
    </div>
  );
}

export function DocMergeView({
  title,
  hunks,
  resolutions,
  onResolve,
  onClearResolution,
  errors = {},
  resolver,
  attachments,
  publishing = false,
  publishError,
  onPublish,
  onDiscardDraft,
  onClose,
  labels,
}: DocMergeViewProps) {
  const copy = useUiCopy().docs.merge;
  const readingAttributes = useReadingAttributes();
  const baseId = useId();
  const os = currentOs();
  const modSymbol = os === "mac" ? "⌘" : "Ctrl+";

  const {
    mineTitle,
    theirsTitle,
    autoMineLabel,
    autoTheirsLabel,
    autoBothLabel,
    deletedMineLabel,
    deletedTheirsLabel,
    deletedBothLabel,
    reasonLabels,
    discardLabel,
    discardConfirmMessage,
    intro,
  } = labels;

  const conflicts = useMemo(
    () =>
      hunks.filter((hunk): hunk is Extract<DocMergeHunk, { kind: "conflict" }> => {
        return hunk.kind === "conflict";
      }),
    [hunks],
  );
  const conflictIds = useMemo(() => conflicts.map((c) => c.id), [conflicts]);
  const resolvedCount = conflicts.filter((c) => resolutions[c.id] !== undefined).length;
  const allDecided = resolvedCount === conflicts.length;

  const [activeId, setActiveId] = useState<number | null>(() => conflictIds[0] ?? null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);

  const rootRef = useRef<HTMLDivElement>(null);
  const publishRef = useRef<HTMLButtonElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const sectionRefs = useRef(new Map<number, HTMLElement>());
  const pendingFocusRef = useRef<number | "publish" | null>(null);

  useEffect(() => {
    setActiveId((current) => {
      if (current !== null && conflictIds.includes(current)) return current;
      const firstUndecided = conflicts.find((c) => resolutions[c.id] === undefined);
      return firstUndecided?.id ?? conflictIds[0] ?? null;
    });
    setUndoStack((stack) => stack.filter((entry) => conflictIds.includes(entry.id)));
  }, [conflictIds, conflicts, resolutions]);

  useEffect(() => {
    if (editingId !== null) textareaRef.current?.focus();
  }, [editingId]);

  const focusConflict = useCallback((id: number) => {
    setActiveId(id);
    const element = sectionRefs.current.get(id);
    if (element !== undefined) {
      element.focus();
      if (typeof element.scrollIntoView === "function") {
        element.scrollIntoView({ block: "nearest" });
      }
    }
  }, []);

  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (pending === null) return;
    pendingFocusRef.current = null;
    if (pending === "publish") {
      publishRef.current?.focus();
    } else {
      focusConflict(pending);
    }
  });

  const advanceFocusAfterChoice = useCallback(
    (decidedId: number) => {
      const idx = conflicts.findIndex((c) => c.id === decidedId);
      const after = conflicts
        .slice(idx + 1)
        .find((c) => c.id !== decidedId && resolutions[c.id] === undefined);
      const before = conflicts
        .slice(0, Math.max(0, idx))
        .find((c) => c.id !== decidedId && resolutions[c.id] === undefined);
      const target = after ?? before;
      if (target !== undefined) {
        setActiveId(target.id);
        pendingFocusRef.current = target.id;
      } else {
        pendingFocusRef.current = "publish";
      }
    },
    [conflicts, resolutions],
  );

  const choose = useCallback(
    (id: number, resolution: DocMergeResolution) => {
      if (publishing) return;
      setUndoStack((stack) => [...stack, { id, previous: resolutions[id] }]);
      setEditingId(null);
      advanceFocusAfterChoice(id);
      onResolve(id, resolution);
    },
    [publishing, resolutions, onResolve, advanceFocusAfterChoice],
  );

  const reopenConflict = useCallback(
    (id: number) => {
      if (publishing) return;
      const previous = resolutions[id];
      setUndoStack((stack) => [...stack, { id, previous }]);
      setActiveId(id);
      pendingFocusRef.current = id;
      onClearResolution(id);
    },
    [publishing, resolutions, onClearResolution],
  );

  const startEditing = useCallback(
    (hunk: Extract<DocMergeHunk, { kind: "conflict" }>) => {
      if (publishing) return;
      const existing = resolutions[hunk.id];
      const initial =
        existing === undefined
          ? hunk.mine || hunk.theirs
          : existing.source === "both"
            ? [hunk.theirs, hunk.mine].filter((part) => part !== "").join("\n\n")
            : existing.text;
      setActiveId(hunk.id);
      setEditDraft(initial);
      setEditingId(hunk.id);
    },
    [publishing, resolutions],
  );

  const undoLast = useCallback(() => {
    if (publishing || undoStack.length === 0) return;
    const last = undoStack[undoStack.length - 1]!;
    setUndoStack((stack) => stack.slice(0, -1));
    setEditingId(null);
    setActiveId(last.id);
    pendingFocusRef.current = last.id;
    if (last.previous === undefined) onClearResolution(last.id);
    else onResolve(last.id, last.previous);
  }, [publishing, undoStack, onClearResolution, onResolve]);

  const activeIndex = activeId === null ? -1 : conflictIds.indexOf(activeId);

  const stepConflict = useCallback(
    (delta: -1 | 1) => {
      if (conflictIds.length === 0) return;
      const start = activeIndex === -1 ? (delta > 0 ? -1 : conflictIds.length) : activeIndex;
      const nextIndex = Math.max(0, Math.min(conflictIds.length - 1, start + delta));
      const nextId = conflictIds[nextIndex];
      if (nextId !== undefined) focusConflict(nextId);
    },
    [conflictIds, activeIndex, focusConflict],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (publishing) return;
      if (event.key === "Escape") {
        if (editingId !== null) {
          event.preventDefault();
          pendingFocusRef.current = editingId;
          setEditingId(null);
          return;
        }
        if (confirmingDiscard) {
          event.preventDefault();
          setConfirmingDiscard(false);
          return;
        }
      }
      if (editingId !== null || confirmingDiscard) return;
      const root = rootRef.current;
      if (root === null || !root.contains(document.activeElement)) return;
      if (isShortcutSuppressed(event.nativeEvent, document, true)) return;

      const matched = matchSingleKeyShortcut(event.nativeEvent, {
        app: "web",
        os,
        anyMod: true,
        only: MERGE_SHORTCUT_KEYS,
      });
      if (matched === null) return;

      if (matched === "merge-next") {
        event.preventDefault();
        event.stopPropagation();
        stepConflict(1);
        return;
      }
      if (matched === "merge-previous") {
        event.preventDefault();
        event.stopPropagation();
        stepConflict(-1);
        return;
      }
      if (event.repeat) {
        event.preventDefault();
        return;
      }
      if (matched === "merge-undo") {
        if (undoStack.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          undoLast();
        }
        return;
      }
      const target = event.target as HTMLElement;
      const outsideControl =
        target.closest(INTERACTIVE_SELECTOR) !== null &&
        target.closest("[data-conflict-id]") === null;
      if (outsideControl) return;

      const activeHunk =
        conflicts.find((c) => c.id === activeId) ??
        conflicts.find((c) => resolutions[c.id] === undefined) ??
        conflicts[0];
      if (activeHunk === undefined) return;

      event.preventDefault();
      event.stopPropagation();
      if (matched === "merge-choose-published") {
        choose(activeHunk.id, { source: "theirs", text: activeHunk.theirs });
      } else if (matched === "merge-choose-mine") {
        choose(activeHunk.id, { source: "mine", text: activeHunk.mine });
      } else if (matched === "merge-choose-both") {
        choose(activeHunk.id, { source: "both", text: "" });
      } else if (matched === "merge-write-own") {
        startEditing(activeHunk);
      }
    },
    [
      publishing,
      editingId,
      confirmingDiscard,
      os,
      undoStack.length,
      undoLast,
      stepConflict,
      conflicts,
      activeId,
      resolutions,
      choose,
      startEditing,
    ],
  );

  const firstStable = hunks[0];
  const startsWithH1 =
    firstStable?.kind === "stable" &&
    firstStable.blocks[0] !== undefined &&
    (firstStable.blocks[0] as { type?: string; attrs?: { level?: number } }).type === "heading" &&
    (firstStable.blocks[0] as { attrs?: { level?: number } }).attrs?.level === 1;

  return (
    <div
      ref={rootRef}
      role="region"
      aria-labelledby={`${baseId}-title`}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      data-slot="doc-merge-view"
      {...stylex.props(styles.root, readingRootStyle)}
      {...readingAttributes}
    >
      <div {...stylex.props(styles.bar)}>
        <div {...stylex.props(styles.crumb)}>
          {title ? (
            <>
              <span>{title}</span>
              <span aria-hidden="true"> / </span>
            </>
          ) : null}
          <span id={`${baseId}-title`} {...stylex.props(styles.crumbTitle)}>
            {conflicts.length === 0 ? copy.reviewChanges : copy.chooseStays}
          </span>
        </div>

        <span
          role="status"
          aria-live="polite"
          aria-atomic="true"
          {...stylex.props(styles.pill, allDecided && styles.pillDone)}
        >
          {conflicts.length === 0
            ? copy.noConflicts
            : copy.decided({ resolved: resolvedCount, total: conflicts.length })}
        </span>

        <div {...stylex.props(styles.barActions)}>
          {conflicts.length > 0 ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                style={styles.secondaryBtn}
                aria-label={copy.prevAria}
                disabled={activeIndex <= 0}
                onClick={() => stepConflict(-1)}
              >
                {copy.prev}
                <kbd aria-hidden="true" {...stylex.props(styles.kbd)}>
                  K
                </kbd>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                style={styles.secondaryBtn}
                aria-label={copy.nextAria}
                disabled={activeIndex >= conflicts.length - 1}
                onClick={() => stepConflict(1)}
              >
                {copy.next}
                <kbd aria-hidden="true" {...stylex.props(styles.kbd)}>
                  J
                </kbd>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                style={styles.secondaryBtn}
                aria-label={copy.undoAria}
                disabled={publishing || undoStack.length === 0}
                onClick={undoLast}
              >
                <Undo2 size={13} aria-hidden="true" />
                {copy.undo}
                <kbd aria-hidden="true" {...stylex.props(styles.kbd)}>
                  {modSymbol}Z
                </kbd>
              </Button>
            </>
          ) : null}

          {onDiscardDraft === undefined ? null : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={publishing}
              onClick={() => setConfirmingDiscard(true)}
            >
              {discardLabel}
            </Button>
          )}

          {onClose === undefined ? null : (
            <Button type="button" size="sm" variant="ghost" disabled={publishing} onClick={onClose}>
              {copy.close}
            </Button>
          )}

          <Button
            ref={publishRef}
            type="button"
            size="sm"
            disabled={!allDecided || editingId !== null || publishing}
            onClick={onPublish}
            style={styles.publishBtn}
          >
            {publishing ? copy.publishing : copy.publish}
          </Button>
        </div>
      </div>

      <div {...stylex.props(styles.scroll)}>
        {confirmingDiscard && onDiscardDraft !== undefined ? (
          <div role="region" aria-label={copy.confirmDiscard} {...stylex.props(styles.banner)}>
            <p {...stylex.props(styles.bannerText)}>{discardConfirmMessage}</p>
            <div {...stylex.props(styles.barActions)}>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={publishing}
                onClick={() => setConfirmingDiscard(false)}
              >
                {copy.cancel}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={publishing}
                onClick={() => {
                  setConfirmingDiscard(false);
                  onDiscardDraft();
                }}
              >
                {discardLabel}
              </Button>
            </div>
          </div>
        ) : null}

        {publishError === undefined ? null : (
          <div role="alert" {...stylex.props(styles.banner, styles.bannerDanger)}>
            <p {...stylex.props(styles.bannerText)}>{publishError}</p>
          </div>
        )}

        <article {...stylex.props(styles.doc)}>
          {title && !startsWithH1 ? <h1 {...stylex.props(styles.docHeading)}>{title}</h1> : null}
          <p {...stylex.props(styles.intro)}>{intro}</p>

          {hunks.map((hunk) => {
            if (hunk.kind === "stable") {
              if (
                hunk.blocks.length === 0 &&
                hunk.deleted !== undefined &&
                hunk.deleted.length > 0
              ) {
                const deletedLabel =
                  hunk.origin === "theirs"
                    ? deletedTheirsLabel
                    : hunk.origin === "both"
                      ? deletedBothLabel
                      : deletedMineLabel;
                return (
                  <DeletedStableHunk
                    key={hunk.key}
                    origin={hunk.origin}
                    deleted={hunk.deleted}
                    label={deletedLabel}
                    attachments={attachments}
                  />
                );
              }
              if (hunk.blocks.length === 0) return null;
              if (hunk.origin === "unchanged") {
                return (
                  <div key={hunk.key} {...stylex.props(styles.stableUnchanged)}>
                    <DocBlocksView blocks={hunk.blocks} attachments={attachments} />
                  </div>
                );
              }
              const isTheirs = hunk.origin === "theirs";
              const originLabel = isTheirs
                ? autoTheirsLabel
                : hunk.origin === "both"
                  ? autoBothLabel
                  : autoMineLabel;
              return (
                <div
                  key={hunk.key}
                  data-merge-origin={hunk.origin}
                  {...stylex.props(styles.auto, isTheirs ? styles.autoTheirs : styles.autoMine)}
                >
                  <span
                    {...stylex.props(
                      styles.autoLabel,
                      isTheirs ? styles.autoLabelTheirs : styles.autoLabelMine,
                    )}
                  >
                    {isTheirs ? (
                      <Users size={12} aria-hidden="true" />
                    ) : hunk.origin === "both" ? (
                      <Check size={12} aria-hidden="true" />
                    ) : (
                      <Pencil size={12} aria-hidden="true" />
                    )}
                    {originLabel}
                  </span>
                  <DocBlocksView blocks={hunk.blocks} attachments={attachments} />
                </div>
              );
            }

            const conflictIndex = conflicts.findIndex((c) => c.id === hunk.id);
            const headingId = `${baseId}-cf-${hunk.id}`;
            const taId = `${baseId}-ta-${hunk.id}`;
            const resolution = resolutions[hunk.id];
            const isEditing = editingId === hunk.id;
            const isActive = activeId === hunk.id;
            const error = errors[hunk.id];
            const proposal = resolver?.proposals[hunk.id];

            const setSectionRef = (element: HTMLElement | null) => {
              if (element === null) sectionRefs.current.delete(hunk.id);
              else sectionRefs.current.set(hunk.id, element);
            };

            if (isEditing) {
              return (
                <section
                  key={hunk.id}
                  ref={setSectionRef}
                  tabIndex={-1}
                  aria-labelledby={headingId}
                  data-conflict-id={hunk.id}
                  data-active="true"
                  {...stylex.props(styles.cf, styles.cfActive)}
                >
                  <h3 id={headingId} {...stylex.props(styles.cfHeader)}>
                    <AlertTriangle size={14} aria-hidden="true" />
                    {copy.conflictOf({ number: conflictIndex + 1, total: conflicts.length })} ·{" "}
                    {reasonLabels[hunk.reason]}
                  </h3>
                  <label htmlFor={taId} {...stylex.props(styles.editLabel)}>
                    {copy.writeSection}
                  </label>
                  <Textarea
                    id={taId}
                    ref={textareaRef}
                    disabled={publishing}
                    value={editDraft}
                    onChange={(event) => setEditDraft(event.target.value)}
                    style={styles.textarea}
                  />
                  {error === undefined ? null : (
                    <p role="alert" {...stylex.props(styles.error)}>
                      {error}
                    </p>
                  )}
                  <div {...stylex.props(styles.actions)}>
                    <Button
                      type="button"
                      size="sm"
                      style={styles.publishBtn}
                      disabled={publishing}
                      onClick={() => choose(hunk.id, { source: "edited", text: editDraft })}
                    >
                      {copy.useText}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={publishing}
                      onClick={() => {
                        pendingFocusRef.current = hunk.id;
                        setEditingId(null);
                      }}
                    >
                      {copy.cancel}
                    </Button>
                  </div>
                </section>
              );
            }

            if (resolution !== undefined) {
              const chosenBlocks = chosenBlocksOf(hunk, resolution);
              return (
                <section
                  key={hunk.id}
                  ref={setSectionRef}
                  tabIndex={-1}
                  aria-labelledby={headingId}
                  data-conflict-id={hunk.id}
                  data-resolved="true"
                  data-active={isActive ? "true" : undefined}
                  onFocus={() => setActiveId(hunk.id)}
                  {...stylex.props(styles.cfDone)}
                >
                  <div {...stylex.props(styles.cfDoneBody)}>
                    <h3 id={headingId} {...stylex.props(styles.cfDoneLabel)}>
                      <Check size={13} aria-hidden="true" />
                      <span {...stylex.props(styles.srOnly)}>
                        {copy.conflictOf({ number: conflictIndex + 1, total: conflicts.length })}
                        :{" "}
                      </span>
                      {chosenLabelOf(resolution.source, mineTitle, copy)}
                    </h3>
                    {chosenBlocks === null ? (
                      <pre {...stylex.props(styles.preFallback)}>{resolution.text}</pre>
                    ) : chosenBlocks.length === 0 ? (
                      <div {...stylex.props(styles.deletedChosen)}>
                        <Trash2 size={13} aria-hidden="true" />
                        <span>{copy.deleted}</span>
                      </div>
                    ) : (
                      <DocBlocksView blocks={chosenBlocks} attachments={attachments} />
                    )}
                    {error === undefined ? null : (
                      <p role="alert" {...stylex.props(styles.error)}>
                        {error}
                      </p>
                    )}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={publishing}
                    onClick={(event) => {
                      event.stopPropagation();
                      reopenConflict(hunk.id);
                    }}
                  >
                    {copy.change}
                  </Button>
                </section>
              );
            }

            const basePreview =
              hunk.baseBlocks.length > 0 ? previewTextOfBlocks(hunk.baseBlocks) : "";

            return (
              <section
                key={hunk.id}
                ref={setSectionRef}
                tabIndex={-1}
                aria-labelledby={headingId}
                data-conflict-id={hunk.id}
                data-active={isActive ? "true" : undefined}
                onFocus={() => setActiveId(hunk.id)}
                {...stylex.props(styles.cf, isActive && styles.cfActive)}
              >
                <h3 id={headingId} {...stylex.props(styles.cfHeader)}>
                  <AlertTriangle size={14} aria-hidden="true" />
                  {copy.conflictOf({ number: conflictIndex + 1, total: conflicts.length })} ·{" "}
                  {reasonLabels[hunk.reason]}
                </h3>

                <div
                  role="group"
                  aria-label={copy.choicesAria({ number: conflictIndex + 1 })}
                  {...stylex.props(styles.two)}
                >
                  <ChoiceCard
                    title={theirsTitle}
                    keyHint="1"
                    disabled={publishing}
                    onSelect={() => choose(hunk.id, { source: "theirs", text: hunk.theirs })}
                  >
                    {hunk.theirsBlocks.length === 0 ? (
                      <span {...stylex.props(styles.deleteCard)}>
                        <Trash2 size={14} aria-hidden="true" />
                        {copy.deleteText}
                      </span>
                    ) : (
                      <DocBlocksView
                        blocks={hunk.theirsBlocks}
                        highlightAgainst={hunk.mineBlocks}
                        attachments={attachments}
                      />
                    )}
                  </ChoiceCard>

                  <ChoiceCard
                    title={mineTitle}
                    keyHint="2"
                    disabled={publishing}
                    onSelect={() => choose(hunk.id, { source: "mine", text: hunk.mine })}
                  >
                    {hunk.mineBlocks.length === 0 ? (
                      <span {...stylex.props(styles.deleteCard)}>
                        <Trash2 size={14} aria-hidden="true" />
                        {copy.deleteText}
                      </span>
                    ) : (
                      <DocBlocksView
                        blocks={hunk.mineBlocks}
                        highlightAgainst={hunk.theirsBlocks}
                        attachments={attachments}
                      />
                    )}
                  </ChoiceCard>
                </div>

                {basePreview !== "" ? (
                  <div {...stylex.props(styles.before)}>
                    {copy.before}{" "}
                    {basePreview.length > 200 ? `${basePreview.slice(0, 200)}…` : basePreview}
                  </div>
                ) : null}

                <div {...stylex.props(styles.actions)}>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    style={styles.secondaryBtn}
                    disabled={publishing}
                    onClick={() => choose(hunk.id, { source: "both", text: "" })}
                  >
                    {copy.keepBoth}
                    <kbd aria-hidden="true" {...stylex.props(styles.kbd)}>
                      3
                    </kbd>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    style={styles.secondaryBtn}
                    disabled={publishing}
                    onClick={() => startEditing(hunk)}
                  >
                    {copy.writeOwn}
                    <kbd aria-hidden="true" {...stylex.props(styles.kbd)}>
                      E
                    </kbd>
                  </Button>
                  {resolver === undefined ? null : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      style={styles.secondaryBtn}
                      disabled={publishing || proposal?.status === "running"}
                      onClick={() => resolver.onRun(hunk.id)}
                    >
                      {resolver.label}
                    </Button>
                  )}
                </div>

                {error === undefined ? null : (
                  <p role="alert" {...stylex.props(styles.error)}>
                    {error}
                  </p>
                )}

                {proposal === undefined ? null : (
                  <div role="status" {...stylex.props(styles.aiPanel)}>
                    {proposal.status === "running" ? (
                      <p {...stylex.props(styles.aiSummary)}>{copy.asking}</p>
                    ) : proposal.status === "error" ? (
                      <p role="alert" {...stylex.props(styles.error)}>
                        {proposal.message}
                      </p>
                    ) : (
                      <>
                        <p {...stylex.props(styles.aiTitle)}>{copy.suggestion}</p>
                        {proposal.summary[0] ? (
                          <p {...stylex.props(styles.aiSummary)}>{proposal.summary[0]}</p>
                        ) : null}
                        {proposal.summary[1] ? (
                          <p {...stylex.props(styles.aiSummary)}>{proposal.summary[1]}</p>
                        ) : null}
                        <div {...stylex.props(styles.aiPreview)}>
                          {(() => {
                            const parsed = safeMarkdownBlocks(proposal.text);
                            return parsed !== null && parsed.length > 0 ? (
                              <DocBlocksView blocks={parsed} attachments={attachments} />
                            ) : (
                              <pre {...stylex.props(styles.preFallback)}>{proposal.text}</pre>
                            );
                          })()}
                        </div>
                        <div {...stylex.props(styles.actions)}>
                          <Button
                            type="button"
                            size="sm"
                            style={styles.publishBtn}
                            disabled={publishing}
                            onClick={() => choose(hunk.id, { source: "ade", text: proposal.text })}
                          >
                            {copy.useSuggestion}
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </article>
      </div>
    </div>
  );
}
