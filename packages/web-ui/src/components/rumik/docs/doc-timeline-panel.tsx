import * as stylex from "@stylexjs/stylex";
import { ArrowLeft, ChevronDown, ChevronRight, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { blocksOfDoc, groupTimelineSessions, type DocTimelineRevision } from "@rumik/domain/docs";
import type { Actor } from "@rumik/domain/scope";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { useKeyboardLayer } from "../../../hooks/use-keyboard-layer";
import { Button } from "../../ui/button";
import { DocBlocksView, type DocBlocksAttachments } from "./doc-blocks-view";

const styles = stylex.create({
  panel: {
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
  },
  listWidth: { flex: "0 0 300px", width: "300px" },
  // A selected version takes about half, so it reads next to the current text.
  versionWidth: { flex: "1 1 0", minWidth: "300px" },
  header: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    gap: "8px",
    justifyContent: "space-between",
    paddingBlock: "8px",
    paddingInline: "12px",
  },
  title: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  scroll: { flex: "1 1 0", minHeight: 0, overflowY: "auto", padding: "8px" },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  nested: { paddingLeft: "32px" },
  entry: {
    alignItems: "flex-start",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderColor: { ":focus-visible": v5Accent.acc, default: "transparent" },
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    gap: "6px",
    outline: "none",
    paddingBlock: "6px",
    paddingInline: "8px",
    textAlign: "left",
    width: "100%",
  },
  entryText: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 },
  entryTime: { fontSize: "12.5px", fontWeight: 500 },
  entryMeta: { color: v5.ink3, fontSize: "11.5px" },
  chevron: { color: v5.ink3, flex: "none", marginTop: "3px" },
  leaf: { paddingLeft: "26px" },
  message: {
    alignItems: "flex-start",
    color: v5.ink3,
    display: "flex",
    flexDirection: "column",
    fontSize: "12px",
    gap: "8px",
    margin: 0,
    padding: "8px",
  },
  more: { display: "flex", justifyContent: "center", paddingBlock: "8px" },
  bar: {
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingBlock: "10px",
    paddingInline: "14px",
  },
  versionMeta: { color: v5.ink2, fontSize: "12px", margin: 0 },
  actions: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  note: { color: v5.ink2, fontSize: "12px", margin: 0 },
  warning: { color: v5.dink },
  done: {
    backgroundColor: v5.chip,
    borderRadius: "6px",
    marginBottom: "8px",
  },
  version: {
    flex: "1 1 0",
    minHeight: 0,
    overflowY: "auto",
    paddingBlock: "12px",
    paddingInline: "16px",
  },
});

export type DocTimelineCopy = {
  title: string;
  close: string;
  loading: string;
  offline: string;
  error: string;
  retry: string;
  empty: string;
  loadMore: string;
  loadingMore: string;
  versions(count: number): string;
  back: string;
  versionLoading: string;
  versionError: string;
  emptyVersion: string;
  goBack: string;
  goingBack: string;
  confirmText: string;
  confirm: string;
  cancel: string;
  done: string;
  blocked: string;
  refused: string;
  sources: Record<DocTimelineRevision["source"], string>;
  authors: { agent: string; github: string; system: string; former: string };
};

export const DEFAULT_DOC_TIMELINE_COPY: DocTimelineCopy = {
  title: "Timeline",
  close: "Close timeline",
  loading: "Loading the timeline…",
  offline: "The timeline needs a connection.",
  error: "The timeline could not load.",
  retry: "Try again",
  empty: "No published versions yet.",
  loadMore: "Load more",
  loadingMore: "Loading…",
  versions: (count) => `${count} versions`,
  back: "All versions",
  versionLoading: "Loading this version…",
  versionError: "This version could not load. It may no longer be kept.",
  emptyVersion: "This version has no text.",
  goBack: "Go back to this version",
  goingBack: "Going back…",
  confirmText:
    "Your draft has unpublished changes. Going back replaces its text. You can undo it while the document stays open.",
  confirm: "Replace my draft",
  cancel: "Cancel",
  done: "The text is now that version. Undo in the text brings the previous one back.",
  blocked: "Your latest text is not saved. Save or reload it before going back.",
  refused: "The editor could not take this version. Try again in a moment.",
  sources: {
    save: "Saved",
    publish: "Published",
    ot_snapshot: "Live editing",
    agent: "Agent edit",
    mirror: "Mirror",
  },
  authors: { agent: "Agent", github: "GitHub", system: "System", former: "Former member" },
};

/** What the panel shows and does; `useDocTimeline` in `@rumik/sync-react` has this shape. */
export type DocTimelineState = {
  status: "loading" | "offline" | "error" | "ready";
  revisions: readonly DocTimelineRevision[];
  hasMore: boolean;
  loadingMore: boolean;
  loadMore(): void;
  retry(): void;
  selected: {
    revision: DocTimelineRevision;
    status: "loading" | "ready" | "error";
    content?: unknown;
  } | null;
  select(revision: DocTimelineRevision | null): void;
  retryVersion(): void;
  goingBack: boolean;
  outcome: "done" | "blocked" | "refused" | null;
  goBack(): void;
};

export type DocTimelinePanelProps = {
  timeline: DocTimelineState;
  /** `false` for a reader: no way to go back is drawn. */
  canGoBack: boolean;
  /** Why going back is not possible right now. */
  blockedReason?: string | undefined;
  /** The member's own draft has unpublished changes that going back would replace: ask first. */
  confirmReplace?: boolean;
  memberNames: ReadonlyMap<string, string>;
  formatTime(at: number): string;
  attachments?: DocBlocksAttachments;
  onClose(): void;
  copy?: DocTimelineCopy;
};

function authorName(
  author: Actor,
  names: ReadonlyMap<string, string>,
  copy: DocTimelineCopy,
): string {
  if (author.kind === "member") return names.get(author.id) ?? copy.authors.former;
  if (author.kind === "agent") return copy.authors.agent;
  return author.kind === "integration" ? copy.authors.github : copy.authors.system;
}

/**
 * The published versions of a document, newest first. Versions one author wrote close together are
 * one session that expands. A selected version is shown read-only next to the current text.
 */
export function DocTimelinePanel({
  timeline,
  canGoBack,
  blockedReason,
  confirmReplace = false,
  memberNames,
  formatTime,
  attachments,
  onClose,
  copy = DEFAULT_DOC_TIMELINE_COPY,
}: DocTimelinePanelProps) {
  const { selected, status } = timeline;
  const selectedId = selected?.revision.id ?? null;
  // Revision ids, so a session stays open when a newer or an older page joins it.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<string | null>(null);

  // The question holds the focus: closing it hands the focus back, or Escape stops reaching the panel.
  const refocus = useRef(false);
  const closeQuestion = () => {
    refocus.current = true;
    setConfirming(null);
  };

  const layer = useKeyboardLayer<HTMLElement>({
    open: true,
    onEscape: () => {
      // Offline or failed, neither the question nor the version is on screen.
      if (status !== "ready") onClose();
      else if (confirming !== null) closeQuestion();
      else if (selected !== null) timeline.select(null);
      else onClose();
    },
  });

  // Focus follows the view: into the version, then back to the entry it was opened from.
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const before = shown.current;
    shown.current = selectedId;
    if (before === selectedId) return;
    setConfirming(null);
    const target = selectedId === null ? `[data-revision="${before}"]` : "[data-timeline-back]";
    const panel = layer.ref.current;
    (panel?.querySelector<HTMLElement>(target) ?? panel)?.focus();
  }, [selectedId, layer.ref]);

  useEffect(() => {
    if (confirming !== null || !refocus.current) return;
    refocus.current = false;
    layer.ref.current?.querySelector<HTMLElement>("[data-timeline-go-back]")?.focus();
  }, [confirming, layer.ref]);

  const origin = (revision: DocTimelineRevision) => copy.sources[revision.source];
  const describe = (revision: DocTimelineRevision) =>
    `${authorName(revision.author, memberNames, copy)} · ${origin(revision)}`;

  const entry = (revision: DocTimelineRevision, nested: boolean) => (
    <li key={revision.id}>
      <button
        type="button"
        data-revision={revision.id}
        {...stylex.props(styles.entry, !nested && styles.leaf)}
        onClick={() => timeline.select(revision)}
      >
        <span {...stylex.props(styles.entryText)}>
          <span {...stylex.props(styles.entryTime)}>{formatTime(revision.createdAt)}</span>
          <span {...stylex.props(styles.entryMeta)}>{describe(revision)}</span>
        </span>
      </button>
    </li>
  );

  const list = () => (
    <div {...stylex.props(styles.scroll)}>
      {timeline.outcome === "done" ? (
        <p role="status" {...stylex.props(styles.message, styles.done)}>
          {copy.done}
        </p>
      ) : null}
      {timeline.revisions.length === 0 ? (
        <p {...stylex.props(styles.message)}>{copy.empty}</p>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {groupTimelineSessions(timeline.revisions).map(({ revisions }) => {
            const [newest] = revisions;
            if (revisions.length === 1) return entry(newest, false);
            const open = revisions.some((revision) => expanded.has(revision.id));
            const toggle = () => {
              const next = new Set(expanded);
              for (const revision of revisions) {
                if (open) next.delete(revision.id);
                else next.add(revision.id);
              }
              setExpanded(next);
            };
            const oneOrigin = revisions.every((revision) => revision.source === newest.source);
            const Chevron = open ? ChevronDown : ChevronRight;
            return (
              // Keyed by the oldest entry: a newer save joins the session without replacing it.
              <li key={`session-${revisions[revisions.length - 1]!.id}`}>
                <button
                  type="button"
                  aria-expanded={open}
                  {...stylex.props(styles.entry)}
                  onClick={toggle}
                >
                  <Chevron size={12} aria-hidden="true" {...stylex.props(styles.chevron)} />
                  <span {...stylex.props(styles.entryText)}>
                    <span {...stylex.props(styles.entryTime)}>{formatTime(newest.createdAt)}</span>
                    <span {...stylex.props(styles.entryMeta)}>
                      {[
                        authorName(newest.author, memberNames, copy),
                        copy.versions(revisions.length),
                        ...(oneOrigin ? [origin(newest)] : []),
                      ].join(" · ")}
                    </span>
                  </span>
                </button>
                {open ? (
                  <ul {...stylex.props(styles.list, styles.nested)}>
                    {revisions.map((revision) => entry(revision, true))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {timeline.hasMore ? (
        <div {...stylex.props(styles.more)}>
          <Button
            size="sm"
            variant="ghost"
            aria-disabled={timeline.loadingMore}
            onClick={timeline.loadMore}
          >
            {timeline.loadingMore ? copy.loadingMore : copy.loadMore}
          </Button>
        </div>
      ) : null}
    </div>
  );

  const goBackActions = (version: NonNullable<DocTimelineState["selected"]>) => {
    const disabled = version.status !== "ready" || blockedReason !== undefined;
    if (confirming === version.revision.id && !disabled) {
      return (
        <div role="group" aria-label={copy.confirm}>
          <p {...stylex.props(styles.note)}>{copy.confirmText}</p>
          <div {...stylex.props(styles.actions)}>
            <Button
              size="sm"
              onClick={() => {
                closeQuestion();
                timeline.goBack();
              }}
            >
              {copy.confirm}
            </Button>
            <Button size="sm" variant="ghost" autoFocus onClick={closeQuestion}>
              {copy.cancel}
            </Button>
          </div>
        </div>
      );
    }
    return (
      <div {...stylex.props(styles.actions)}>
        <Button
          size="sm"
          data-timeline-go-back=""
          disabled={disabled}
          aria-disabled={disabled || timeline.goingBack}
          onClick={() => {
            if (timeline.goingBack) return;
            if (confirmReplace) setConfirming(version.revision.id);
            else timeline.goBack();
          }}
        >
          <RotateCcw size={13} aria-hidden="true" />
          {timeline.goingBack ? copy.goingBack : copy.goBack}
        </Button>
      </div>
    );
  };

  const versionText = (version: NonNullable<DocTimelineState["selected"]>) => {
    if (version.status === "loading") {
      return <p {...stylex.props(styles.message)}>{copy.versionLoading}</p>;
    }
    if (version.status === "error") {
      return (
        <div role="alert" {...stylex.props(styles.message)}>
          <span>{copy.versionError}</span>
          <Button size="sm" variant="outline" onClick={timeline.retryVersion}>
            {copy.retry}
          </Button>
        </div>
      );
    }
    const blocks = blocksOfDoc(version.content);
    return blocks.length === 0 ? (
      <p {...stylex.props(styles.message)}>{copy.emptyVersion}</p>
    ) : (
      <DocBlocksView blocks={blocks} {...(attachments === undefined ? {} : { attachments })} />
    );
  };

  const body = () => {
    if (status === "offline" || status === "loading") {
      return (
        <p role="status" {...stylex.props(styles.message)}>
          {status === "offline" ? copy.offline : copy.loading}
        </p>
      );
    }
    if (status === "error") {
      return (
        <div role="alert" {...stylex.props(styles.message)}>
          <span>{copy.error}</span>
          <Button size="sm" variant="outline" onClick={timeline.retry}>
            {copy.retry}
          </Button>
        </div>
      );
    }
    if (selected === null) return list();
    return (
      <>
        <div {...stylex.props(styles.bar)}>
          <p {...stylex.props(styles.versionMeta)}>
            {formatTime(selected.revision.createdAt)} · {describe(selected.revision)}
          </p>
          {canGoBack ? goBackActions(selected) : null}
          {canGoBack && blockedReason !== undefined ? (
            <p {...stylex.props(styles.note)}>{blockedReason}</p>
          ) : null}
          {timeline.outcome === "blocked" || timeline.outcome === "refused" ? (
            <p role="alert" {...stylex.props(styles.note, styles.warning)}>
              {copy[timeline.outcome]}
            </p>
          ) : null}
        </div>
        <div {...stylex.props(styles.version)} tabIndex={0}>
          {versionText(selected)}
        </div>
      </>
    );
  };

  return (
    <aside
      ref={layer.ref}
      onKeyDown={layer.onKeyDown}
      aria-label={copy.title}
      tabIndex={-1}
      {...stylex.props(
        styles.panel,
        selected !== null && status === "ready" ? styles.versionWidth : styles.listWidth,
      )}
    >
      <div {...stylex.props(styles.header)}>
        {selected !== null && status === "ready" ? (
          <Button
            size="sm"
            variant="ghost"
            data-timeline-back=""
            onClick={() => timeline.select(null)}
          >
            <ArrowLeft size={13} aria-hidden="true" />
            {copy.back}
          </Button>
        ) : (
          <h2 {...stylex.props(styles.title)}>{copy.title}</h2>
        )}
        <Button size="icon-sm" variant="ghost" aria-label={copy.close} onClick={onClose}>
          <X size={14} />
        </Button>
      </div>
      {body()}
    </aside>
  );
}
