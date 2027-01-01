import * as stylex from "@stylexjs/stylex";
import { ArrowLeft, ChevronDown, ChevronRight, Lock, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  blocksOfDoc,
  draftEntry,
  groupTimelineEntries,
  publishedEntry,
  type DocTimelineDraftVersion,
  type DocTimelineEntry,
  type DocTimelineRevision,
} from "@rumik/domain/docs";
import type { Actor } from "@rumik/domain/scope";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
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
    fontSize: typeScale.caption,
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
    borderRadius: radii.chip,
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
  entryTime: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    fontSize: typeScale.label,
    fontWeight: 500,
    gap: "6px",
  },
  onlyYou: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderRadius: radii.chip,
    color: v5.ink2,
    display: "inline-flex",
    fontSize: typeScale.caption,
    fontWeight: 500,
    gap: "3px",
    paddingBlock: "1px",
    paddingInline: "5px",
  },
  entryMeta: { color: v5.ink3, fontSize: typeScale.small },
  chevron: { color: v5.ink3, flex: "none", marginTop: "3px" },
  leaf: { paddingLeft: "26px" },
  message: {
    alignItems: "flex-start",
    color: v5.ink3,
    display: "flex",
    flexDirection: "column",
    fontSize: typeScale.small,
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
  versionMeta: { color: v5.ink2, fontSize: typeScale.small, margin: 0 },
  actions: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  question: { display: "flex", flexDirection: "column", gap: "8px" },
  note: { color: v5.ink2, fontSize: typeScale.small, margin: 0 },
  warning: { color: v5.dink },
  done: {
    backgroundColor: v5.chip,
    borderRadius: radii.chip,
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
  draftsError: string;
  draftVersion: string;
  closedDraft: string;
  onlyYou: string;
  expires(day: string): string;
  expired(day: string): string;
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
  shareText: string;
  share: string;
  cancel: string;
  done: string;
  blocked: string;
  refused: string;
  sources: Record<DocTimelineRevision["source"], string>;
  authors: { agent: string; github: string; system: string; former: string; unnamed: string };
};

export const DEFAULT_DOC_TIMELINE_COPY: DocTimelineCopy = {
  title: "Timeline",
  close: "Close timeline",
  loading: "Loading the timeline…",
  offline: "The timeline needs a connection.",
  error: "The timeline could not load.",
  retry: "Try again",
  empty: "No versions yet.",
  draftsError: "Your draft versions could not load.",
  draftVersion: "Draft version",
  closedDraft: "Closed draft",
  onlyYou: "Only you",
  expires: (day) => `Expires ${day}`,
  expired: (day) => `This draft expired on ${day} and can no longer be opened.`,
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
  shareText:
    "Only you can see this draft. In this document, everyone who can read it will see the text.",
  share: "Show it to everyone",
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
  authors: {
    agent: "Agent",
    github: "GitHub",
    system: "System",
    former: "Former member",
    unnamed: "Unnamed member",
  },
};

/** What the panel shows and does; `useDocTimeline` in `@rumik/sync-react` has this shape. */
export type DocTimelineState = {
  status: "loading" | "offline" | "error" | "ready";
  entries: readonly DocTimelineEntry[];
  draftsFailed: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore(): void;
  retry(): void;
  selected: {
    entry: DocTimelineEntry;
    status: "loading" | "ready" | "error" | "expired";
    content?: unknown;
  } | null;
  select(entry: DocTimelineEntry | null): void;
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
  /** Edits reach every reader at once: ask before the member's own draft text does. */
  editsAreShared?: boolean;
  memberNames: ReadonlyMap<string, string>;
  formatTime(at: number): string;
  /** The day a closed draft expires. */
  formatDay(at: number): string;
  attachments?: DocBlocksAttachments;
  onClose(): void;
  copy?: DocTimelineCopy;
};

function authorName(
  author: Actor,
  names: ReadonlyMap<string, string>,
  copy: DocTimelineCopy,
): string {
  if (author.kind === "member") {
    const name = names.get(author.id);
    if (name === undefined) return copy.authors.former;
    return name.trim() === "" ? copy.authors.unnamed : name;
  }
  if (author.kind === "agent") return copy.authors.agent;
  return author.kind === "integration" ? copy.authors.github : copy.authors.system;
}

/**
 * The published versions of a document and the member's own draft versions, newest first. Published
 * versions one author wrote close together are one session that expands. A selected version is
 * shown read-only next to the current text.
 */
export function DocTimelinePanel({
  timeline,
  canGoBack,
  blockedReason,
  confirmReplace = false,
  editsAreShared = false,
  memberNames,
  formatTime,
  formatDay,
  attachments,
  onClose,
  copy = DEFAULT_DOC_TIMELINE_COPY,
}: DocTimelinePanelProps) {
  const { selected, status } = timeline;
  const selectedId = selected?.entry.id ?? null;
  // Revision ids, so a session stays open when a newer or an older page joins it.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<{ id: string; text: string } | null>(null);

  // The question holds the focus: closing it hands the focus back, or Escape stops reaching the panel.
  const refocus = useRef(false);
  const closeQuestion = () => {
    refocus.current = true;
    setConfirming(null);
  };

  // Only while it can be answered: what cannot be gone back to asks nothing.
  let question: { text: string; confirm: string } | null = null;
  if (confirmReplace) question = { text: copy.confirmText, confirm: copy.confirm };
  else if (editsAreShared && selected?.entry.type === "draft") {
    question = { text: copy.shareText, confirm: copy.share };
  }
  // The answer is only good for the question that was asked, not for one that took its place.
  const asking =
    selected?.status === "ready" &&
    blockedReason === undefined &&
    confirming?.id === selectedId &&
    confirming?.text === question?.text
      ? question
      : null;

  const layer = useKeyboardLayer<HTMLElement>({
    open: true,
    onEscape: () => {
      // Offline or failed, neither the question nor the version is on screen.
      if (status !== "ready") onClose();
      else if (asking !== null) closeQuestion();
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
    const target = selectedId === null ? `[data-entry="${before}"]` : "[data-timeline-back]";
    const panel = layer.ref.current;
    (panel?.querySelector<HTMLElement>(target) ?? panel)?.focus();
  }, [selectedId, layer.ref]);

  useEffect(() => {
    if (confirming !== null || !refocus.current) return;
    refocus.current = false;
    layer.ref.current?.querySelector<HTMLElement>("[data-timeline-go-back]")?.focus();
  }, [confirming, layer.ref]);

  // What held the focus can leave the screen on its own: an entry that expires or a retry that
  // worked. The panel takes the focus then, so it never falls to the page and Escape still works.
  const focused = useRef<Element | null>(null);
  useEffect(() => {
    const last = focused.current;
    if (last === null || last.isConnected || document.activeElement !== document.body) return;
    focused.current = null;
    layer.ref.current?.focus();
  });

  const origin = (revision: DocTimelineRevision) => copy.sources[revision.source];
  const describe = (revision: DocTimelineRevision) =>
    `${authorName(revision.author, memberNames, copy)} · ${origin(revision)}`;

  const draftKind = (version: DocTimelineDraftVersion) =>
    version.kind === "discarded" ? copy.closedDraft : copy.draftVersion;
  const expiry = (version: DocTimelineDraftVersion) =>
    version.expiresAt === undefined ? [] : [copy.expires(formatDay(version.expiresAt))];
  const onlyYou = () => (
    <span {...stylex.props(styles.onlyYou)}>
      <Lock size={9} aria-hidden="true" />
      {copy.onlyYou}
    </span>
  );

  const entry = (revision: DocTimelineRevision, nested: boolean) => (
    <li key={revision.id}>
      <button
        type="button"
        data-entry={revision.id}
        {...stylex.props(styles.entry, !nested && styles.leaf)}
        onClick={() => timeline.select(publishedEntry(revision))}
      >
        <span {...stylex.props(styles.entryText)}>
          <span {...stylex.props(styles.entryTime)}>{formatTime(revision.createdAt)}</span>
          <span {...stylex.props(styles.entryMeta)}>{describe(revision)}</span>
        </span>
      </button>
    </li>
  );

  const draftItem = (version: DocTimelineDraftVersion) => (
    <li key={version.id}>
      <button
        type="button"
        data-entry={version.id}
        {...stylex.props(styles.entry, styles.leaf)}
        onClick={() => timeline.select(draftEntry(version))}
      >
        <span {...stylex.props(styles.entryText)}>
          <span {...stylex.props(styles.entryTime)}>
            {formatTime(version.savedAt)}
            {onlyYou()}
          </span>
          <span {...stylex.props(styles.entryMeta)}>
            {[draftKind(version), ...expiry(version)].join(" · ")}
          </span>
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
      {timeline.draftsFailed ? (
        <div role="alert" {...stylex.props(styles.message)}>
          <span>{copy.draftsError}</span>
          <Button size="sm" variant="outline" onClick={timeline.retry}>
            {copy.retry}
          </Button>
        </div>
      ) : null}
      {timeline.entries.length === 0 ? (
        timeline.hasMore ? null : (
          <p {...stylex.props(styles.message)}>{copy.empty}</p>
        )
      ) : (
        <ul {...stylex.props(styles.list)}>
          {groupTimelineEntries(timeline.entries).map((group) => {
            if (group.type === "draft") return draftItem(group.version);
            const { revisions } = group;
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
    if (asking !== null) {
      return (
        <div role="group" aria-label={asking.confirm} {...stylex.props(styles.question)}>
          <p {...stylex.props(styles.note)}>{asking.text}</p>
          <div {...stylex.props(styles.actions)}>
            <Button
              size="sm"
              onClick={() => {
                closeQuestion();
                timeline.goBack();
              }}
            >
              {asking.confirm}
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
            if (question !== null) setConfirming({ id: version.entry.id, text: question.text });
            else timeline.goBack();
          }}
        >
          <RotateCcw size={13} aria-hidden="true" />
          {timeline.goingBack ? copy.goingBack : copy.goBack}
        </Button>
      </div>
    );
  };

  const versionMeta = ({ entry: picked }: NonNullable<DocTimelineState["selected"]>) =>
    picked.type === "published"
      ? [formatTime(picked.at), describe(picked.revision)]
      : [formatTime(picked.at), draftKind(picked.version), copy.onlyYou, ...expiry(picked.version)];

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
    if (selected.entry.type === "draft" && selected.status === "expired") {
      const { expiresAt, savedAt } = selected.entry.version;
      return (
        <div {...stylex.props(styles.bar)}>
          <p {...stylex.props(styles.versionMeta)}>
            {[formatTime(savedAt), draftKind(selected.entry.version), copy.onlyYou].join(" · ")}
          </p>
          <p role="alert" {...stylex.props(styles.note, styles.warning)}>
            {copy.expired(formatDay(expiresAt ?? savedAt))}
          </p>
        </div>
      );
    }
    return (
      <>
        <div {...stylex.props(styles.bar)}>
          <p {...stylex.props(styles.versionMeta)}>{versionMeta(selected).join(" · ")}</p>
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
        <div
          role="region"
          aria-label={versionMeta(selected).join(" · ")}
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll area needs keyboard focus.
          tabIndex={0}
          {...stylex.props(styles.version)}
        >
          {versionText(selected)}
        </div>
      </>
    );
  };

  return (
    <aside
      ref={layer.ref}
      onKeyDown={layer.onKeyDown}
      onFocus={(event) => (focused.current = event.target)}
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
