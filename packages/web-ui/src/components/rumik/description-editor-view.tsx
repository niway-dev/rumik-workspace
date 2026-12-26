import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { reading } from "@rumik/tokens/reading.stylex";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import {
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from "react";
import { closeHistory } from "@tiptap/pm/history";
import { NodeSelection, Selection, type Transaction } from "@tiptap/pm/state";
import {
  createEditorExtensions,
  RECORDING_BLOCK_NAME,
  recordingAttrs,
  type RecordingBlockAttrs,
  type RecordingKind,
  type RecordingLine,
} from "@rumik/markdown";
import type { MentionDirectory } from "@rumik/markdown/mentions";
import { v5 } from "@rumik/tokens/v5.stylex";
import { isPlainEscape } from "../../hooks/use-keyboard-layer";
import { Button } from "../ui/button";
import { readingRootStyle, useReadingAttributes } from "./reading-root";
import { BlockControls } from "./docs/block-controls";
import { TableControls } from "./docs/table-controls";
import { BlockMoveUndoGuard, type BlockMovePlanner } from "./docs/block-move-port";
import { CodeBlockSnippet } from "./docs/editor-code-block";
import { CodeBlockHighlight } from "./docs/editor-code-highlight";
import {
  activeOutlineIndex,
  headingPosition,
  liveOutline,
  type DocOutlineEntry,
} from "./docs/doc-outline";
import {
  runEditorCommand,
  type CommandActionContext,
  type EditorCommandActions,
  type EditorCommandId,
  type EditorCommandLabels,
} from "./docs/editor-commands";
import type { DocumentCreateResult, DocumentLinksPort } from "./docs/editor-document-links";
import { nodeAnchor, trackRange } from "./docs/editor-link-anchor";
import { MemberMentionView, setMentionViewDirectory } from "./docs/editor-member-mention-view";
import { createMentionDomHandlers } from "./docs/editor-member-mentions";
import { createReferenceMenu, isDocumentKey } from "./docs/editor-reference-menu";
import { DocsInteractions, getSuggestionController } from "./docs/editor-interactions";
import { pasteLiteral, pasteMarkdown } from "./docs/editor-markdown-paste";
import {
  MarkdownPasteTarget,
  withPasteMarkdownCommand,
} from "./docs/editor-paste-markdown-command";
import {
  createCommandProvider,
  EditorSuggestionPopup,
  useEditorSuggestions,
  type SuggestionProvider,
  type SuggestionSelection,
} from "./docs/editor-suggestions";
import {
  DocTagHighlights,
  readInlineTags,
  setTagClickHandler,
  type TagClickHandler,
} from "./docs/editor-tag-decorations";
import type { BodySize } from "@rumik/domain/docs";
import { StampedLine } from "./docs/editor-stamped-line";
import { DocSizeGuard } from "./docs/editor-size-guard";
import { AfterRecordingPlaceholder } from "./after-recording-placeholder";
import { defaultTriggers, type TriggerDefinition } from "./docs/editor-triggers";
import type { DocumentCreationFlow } from "./docs/use-document-links";
import { fileBlockView } from "./file-block-view";
import { RecordingBlockContext, type RecordingBlockHost } from "./notes/recording-block-context";
import { recordingBlockView } from "./notes/recording-block-view";
import {
  ALLOW_LIVE_RECORDING_REPLACE,
  appendRecordingLine,
  insertRecordingBlock,
  LiveRecordingGuard,
  openRecordingSession,
  RecordingIdGuard,
  replaceRecordingLines,
  updateRecordingBlock,
  type RecordingPatch,
  type RecordingSessionTarget,
} from "./notes/recording-editor";
import { noteContentSummary, type NoteContentSummary } from "./notes/recording-model";
import {
  attachmentImageView,
  createImageUploadExtension,
  docImageView,
  hasUploadInFlight,
  AttachFileButton,
  ImageUrlsProvider,
  uploadFiles,
  useDescriptionImages,
  type DescriptionImages,
  type ImageController,
} from "./description-images";
import {
  blockControlsLabelsFrom,
  codeBlockLabelsFrom,
  commandLabelsFrom,
  pickerMessagesFrom,
  referenceLabelsFrom,
} from "./docs/editor-copy";
import { useUiCopy } from "../../lib/copy/context";

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: "8px" },
  title: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: reading.labelSize,
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  // The issue description: no frame and no focus ring, only the caret. A hover tint says "this is
  // editable" and fades once the writer is inside.
  editor: {
    backgroundColor: { ":focus-within": "transparent", ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.control,
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: reading.fontFamily,
    fontSize: reading.size,
    fontWeight: reading.weight,
    letterSpacing: reading.letterSpacing,
    lineHeight: reading.lineHeight,
    marginInline: "-8px",
    minHeight: "64px",
    padding: "6px 8px",
    userSelect: "text",
  },
  // The Docs page: the text is the page, so no frame, radius, inset or focus shadow. The wrapper
  // grows through the viewport, so a click below the last line still lands in the document.
  pageWrap: {
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "text",
    display: "flex",
    flexDirection: "column",
    fontFamily: reading.fontFamily,
    fontSize: reading.size,
    fontWeight: reading.weight,
    letterSpacing: reading.letterSpacing,
    lineHeight: reading.lineHeight,
    minHeight: "60vh",
    paddingBottom: "35vh",
    position: "relative",
    userSelect: "text",
  },
  pageWrapReadOnly: {
    cursor: "default",
  },
  // The editable root of the Docs page. The browser focus ring and the desktop `:focus-visible`
  // rule are replaced by the caret, plus the active-block cue under forced colors only.
  pageRoot: {
    flex: "1 1 auto",
    outline: "none",
    outlineStyle: "none",
    userSelect: "text",
  },
  // Drawn only while forced colors are active (see `useForcedColors`): the page is Notion-style, so
  // no accent bar shows in the normal themes, where the caret and the block controls say where the
  // writer is. A forced-colors theme drops the controls' tints, so it gets this `Highlight` line.
  cue: {
    backgroundColor: "Highlight",
    borderRadius: "1px",
    pointerEvents: "none",
    position: "absolute",
    width: "2px",
  },
  // The empty-page hint is an overlay of this view, never a node of the document: it sits on the
  // first line, takes no pointer event and is gone as soon as there is anything to read.
  hint: {
    color: v5.ink3,
    margin: 0,
    pointerEvents: "none",
    insetInlineStart: 0,
    position: "absolute",
    right: 0,
    top: 0,
    userSelect: "none",
  },
  notice: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: reading.metaSize,
    gap: "8px",
    margin: 0,
  },
  saving: { color: v5.ink3, fontSize: reading.metaSize, margin: 0 },
  tools: { alignItems: "center", display: "flex", gap: "4px", marginTop: "-4px" },
});

/**
 * The margin the block controls hang in before the column of the page. The text, the empty hint
 * and the title and properties above all keep the column's left edge; the host leaves this much
 * free before the column (`docs-screen`: 68px of start padding). The active-block cue sits
 * `CUE_OFFSET` px before the text, in the clearance between the handle and the text.
 */
const BLOCK_GUTTER = 68;
const CUE_OFFSET = 10;

const FORCED_COLORS = "(forced-colors: active)";
const subscribeForcedColors = (onChange: () => void) => {
  if (typeof window.matchMedia !== "function") return () => {};
  const query = window.matchMedia(FORCED_COLORS);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};
const forcedColorsNow = () =>
  typeof window.matchMedia === "function" && window.matchMedia(FORCED_COLORS).matches;

/** True while the user agent forces its own colors (Windows High Contrast and the like). */
function useForcedColors(): boolean {
  return useSyncExternalStore(subscribeForcedColors, forcedColorsNow, () => false);
}

/** The empty document a body that was never saved starts from. */
const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };

/** The `/` menu: the only one the Docs page opens until a host supplies more (`editorMenus`). */
const COMMAND_TRIGGER = defaultTriggers().filter((trigger) => trigger.id === "command");

/** The paste key in the words of this platform, for the Paste as Markdown target. */
function pasteShortcut(): string {
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/u.test(navigator.platform ?? "");
  return mac ? "⌘V" : "Ctrl+V";
}

/**
 * What a host adds to the Docs page menus (`presentation="page"`). The page opens the `/` command
 * menu by itself; `@`, `#` and `[[` need a trigger here and a provider that answers it, so a
 * feature that owns documents, tags or people plugs in without this view knowing about it:
 *
 *   editorMenus={{
 *     triggers: defaultTriggers().filter((trigger) => trigger.id !== "command"),
 *     providers: [documentProvider, tagProvider],
 *     commandActions: { "link-document": ..., "new-document": ... },
 *   }}
 *
 * Pass a stable object (memoize it). `triggers` is read when the editor is created and again when
 * the set of trigger ids changes; the other fields are read on every render.
 */
export type DescriptionEditorMenus = {
  /** Triggers to open besides `/`. Their ids must be served by a provider. */
  triggers?: readonly TriggerDefinition[];
  /** Item sources for those triggers (or extra ones for `command`). */
  providers?: readonly SuggestionProvider[];
  /** Handlers for the `/` entries that need another surface; an entry without one stays hidden. */
  commandActions?: EditorCommandActions;
  /** Localized names, descriptions and search aliases of the `/` entries. */
  commandLabels?: EditorCommandLabels;
  /**
   * With `documentLinks`, `@` lists documents. To list people beside them, return a composite of
   * the documents provider and the people provider (`composeSuggestionProviders`). Pass a stable
   * function. People stay out of the reference menu itself: it knows nothing about them.
   */
  composeMentions?: (documents: SuggestionProvider) => SuggestionProvider;
  /** Opens the web-link dialog for selected text or an enclosing web link (`Mod+K`). */
  openUrlLink?: (editor: Editor) => boolean;
};

/** A Markdown paste that changed nothing, with the text the member may still paste as it is. */
type PasteIssue = { text: string; reason: string };

/** The stored body of one issue. */
export type DescriptionBody = { rev: number; content: unknown };

/** What a save did. A `failed` save has already told the member why (the caller owns that copy). */
export type DescriptionSaveResult =
  | { status: "saved"; rev: number }
  | { status: "conflict" }
  | { status: "failed" };

/** What `flush()` found: nothing to save, the text saved, or text that could not be saved. */
export type DescriptionFlushResult = "clean" | "saved" | "blocked";

/**
 * A way for the host to ask about the editor before it unmounts it (a tab switch, a close).
 * `flush()` never throws and never discards text: `"blocked"` means the typed text is still only
 * in the editor (a conflict, a failed save, or offline), so the host must keep the editor or ask.
 */
/** One run of a paragraph appended from outside the keyboard. */
export type ParagraphPart = { text: string; code?: boolean };

export type DescriptionEditorHandle = {
  /**
   * Scrolls to the `index`-th heading of the document as it is now (`DocOutlineEntry.index`), and
   * puts the caret there when the editor is editable. `false` when that heading no longer exists.
   */
  revealHeading(index: number): boolean;
  /** Typed text differs from the last loaded or saved body. A running save does not count. */
  isDirty(): boolean;
  /** The typed text as plain text, paragraphs on separate lines. For a host that cannot save it. */
  getText(): string;
  /** Puts the caret at the end of the text, so a note opened to capture an idea takes typing at once. */
  /** Puts the caret at the end; false while the editor does not exist yet (it mounts after first paint). */
  focus(): boolean;
  /** The ProseMirror JSON of the document as typed now (`null` while the editor does not exist yet). */
  getContent(): unknown;
  /**
   * Appends one plain-text paragraph at the END of the document (a trailing empty paragraph is
   * filled instead of leaving a blank line), without taking the focus or moving a caret placed
   * elsewhere. The edit is dirty like typed text; when the editor is not focused no blur will come,
   * so the save runs right away. `false`, doing nothing, while the editor does not exist yet or is
   * read-only. Text that is empty after trimming is a no-op that reports `true`.
   */
  appendParagraph(text: string): boolean;
  /**
   * The same append for a paragraph of several runs, each optionally inline code (a time chip
   * followed by text). Without a code mark in the schema the runs are written as plain text.
   */
  appendParagraphParts(parts: readonly ParagraphPart[]): boolean;
  /**
   * Replaces the whole document with `content` (a ProseMirror `doc` JSON) as one undoable step, dirty
   * like typed text and saved right away when the editor is not focused. `false`, doing nothing,
   * while the editor does not exist yet or is read-only, or when `content` does not fit the schema.
   */
  replaceContent(content: unknown): boolean;
  flush(): Promise<DescriptionFlushResult>;
  /**
   * Adds a recording block at the boundary of the current block (at the end when no caret was
   * placed). The recording methods never take the focus or move the caret, are not undo steps,
   * and answer `false`, doing nothing, while the editor does not exist yet or is read-only.
   */
  insertRecordingBlock(attrs: Partial<RecordingBlockAttrs>): boolean;
  /** Makes the block of a session, or notes on it that the session continues it. */
  openRecordingSession(session: RecordingSessionTarget): boolean;
  /** Adds a spoken line to a recording. `session` recreates a block deleted while recording. */
  appendRecordingLine(
    recordingId: string,
    line: RecordingLine,
    session?: RecordingSessionTarget,
  ): boolean;
  /** `true` with nothing done when the note no longer holds the recording. */
  updateRecordingBlock(recordingId: string, patch: RecordingPatch): boolean;
  /**
   * Replaces every line of a recording in one step (a regenerated transcript), and its length when
   * `durationMs` is given. `true` with nothing done when the note no longer holds the recording.
   */
  replaceRecordingLines(recordingId: string, lines: RecordingLine[], durationMs?: number): boolean;
  /**
   * Runs a `/` command at the caret and focuses the editor. `newBlock` runs it on a new line after
   * the current block unless that line is already empty.
   */
  runCommand(command: EditorCommandId, options?: { newBlock: boolean }): boolean;
};

/**
 * What a collaboration layer needs of the editor (Layer 7.4): the Tiptap state and dispatch, the
 * plugin registry (the OT `collab` plugin attaches and detaches at runtime), and the loaded body
 * the typed text is compared with. `@rumik/sync-react` declares the same shape as `CollabEditorPort`.
 */
export type DescriptionEditorPort = {
  getState(): Editor["state"];
  dispatch(tr: Parameters<Editor["view"]["dispatch"]>[0]): void;
  registerPlugin(plugin: Parameters<Editor["registerPlugin"]>[0]): void;
  unregisterPlugin(key: Parameters<Editor["unregisterPlugin"]>[0]): void;
  onUpdate(listener: () => void): () => void;
  getLoaded(): { rev: number; content: unknown } | null;
  isDirty(): boolean;
  notifyChanged(): void;
  /**
   * The session detached: `content` is the last document the server confirmed. It becomes the
   * baseline, with the newest stored revision this view was given.
   */
  rebase(content: unknown): void;
};

/**
 * A live collaboration over the body. While `active`, the body is carried by the OT session: a
 * blur never saves, "dirty" means steps wait to be sent, and `flush()` sends them.
 */
export type DescriptionCollab = {
  active: boolean;
  flush(): Promise<DescriptionFlushResult>;
  hasUnsynced(): boolean;
};

export type DescriptionEditorViewProps = {
  /**
   * The stored body: `undefined` while it is being read (the editor stays read-only), `null` when
   * the issue has none yet. Only the first answer is loaded; later ones never replace typed text.
   */
  body: DescriptionBody | null | undefined;
  /** The body is shown, never edited. May change while the editor is open (the desktop going offline). */
  readOnly?: boolean;
  /** Why the body is read-only, shown under the editor. */
  readOnlyNotice?: string;
  /** Saves the typed content over the revision it was loaded from. */
  onSave(input: { content: unknown; baseRev: number }): Promise<DescriptionSaveResult>;
  /**
   * Asks the source for the newest body, bypassing any stored copy. `undefined` means it could not
   * be read: the typed text is then kept.
   */
  onReload(): Promise<DescriptionBody | null | undefined>;
  /** A one-line message for the member: a failed reload (`error`) or the edits discarded (`info`). */
  onNotify(message: string, kind: "info" | "error"): void;
  /** Optional. Exposes `isDirty()` and `flush()` to a host that unmounts the editor (the desktop tabs). */
  editorHandleRef?: Ref<DescriptionEditorHandle>;
  /** Optional. Called when the dirty state changes, so a host can show it (the desktop tab dot). */
  onDirtyChange?: (dirty: boolean) => void;
  /** The section heading; `null` hides it (a doc body has the page title instead). Default `Description`. */
  heading?: string | null;
  /** The accessible name of the editing field. Default `Description`. */
  ariaLabel?: string;
  /** What the body is, so the member's messages name it. Default `description`. */
  noun?: "description" | "doc" | "note";
  /** Optional. Hands the host the editor's port once the body is loaded (`null` on unmount). */
  onCollabPort?: (port: DescriptionEditorPort | null) => void;
  /** Optional. The live collaboration state; see {@link DescriptionCollab}. */
  collab?: DescriptionCollab;
  /**
   * Optional, for writers only. Called with the title of a clicked `[[Ghost Title]]`: it creates
   * (or finds) the doc and answers its key (`DOC-12`), which replaces the ghost in the text;
   * `null` leaves the ghost as it is. Without it, or while the editor is read-only, a ghost link
   * is plain muted text.
   */
  onResolveGhostLink?: (title: string) => Promise<string | null>;
  /**
   * How the editor looks. `field` (default) is a bordered input, as in an issue. `page` is the
   * Docs writing surface: no frame or inset, the text starts at the left edge of the page, and a
   * click below the last line puts the caret at the end.
   */
  presentation?: "field" | "page";
  /**
   * Optional. The headings of the document as it is in the editor, told after the body loads and
   * after every change of the document (typing, undo, a remote step), never for a selection move.
   */
  onOutlineChange?: (outline: DocOutlineEntry[]) => void;
  /**
   * Optional. The index (an {@link DocOutlineEntry}'s `index`) of the heading whose section holds
   * the cursor, told when it changes; `null` before the first heading.
   */
  onActiveHeadingChange?: (index: number | null) => void;
  /** Optional, `page` only. Plugs more menus (`@`, `#`, `[[`) into the editor; see {@link DescriptionEditorMenus}. */
  editorMenus?: DescriptionEditorMenus;
  /**
   * Optional, `page` only. Document references (Layer 3): the `@`, `[[`, `/link-document` and
   * `/new` menus, the title each reader sees for a `[[DOC-42]]`, opening it by pointer or keyboard,
   * and Back restoring the caret. `useDocumentLinks().viewProps` supplies this and `documentCreation`.
   * The port is read on every use, so a rebuilt port (a revoked doc, lost access) takes effect at once.
   */
  documentLinks?: DocumentLinksPort;
  /** Optional. The creation preview of the host; without it `Create` rows and `/new` are hidden. */
  documentCreation?: DocumentCreationFlow;
  /** Optional. Called when the live `#tags` in the editor body change. */
  onInlineTagsChange?(tags: string[]): void;
  /**
   * Optional, `page` only. Called when a writer clicks a `#tag` (a plain primary click; the click
   * still places the caret). It works in a read-only page too. Without it, tags are painted but
   * clicking one does nothing.
   */
  onTagClick?: TagClickHandler;
  /**
   * Optional, `page` only. What this viewer may know of the workspace's members: every stored
   * `@mention` is painted with the name this directory gives, at view time, and never written to
   * the document. A member it does not hold (or no directory yet) reads as an unavailable mention.
   */
  mentionDirectory?: MentionDirectory;
  /**
   * Optional, `page` only. The solo-only planner of the host (`createSoloBlockMovePlanner`),
   * injected so web-ui never imports sync-react. Without one, or while it says no, block moves
   * are off (fail closed); duplicate, delete and `+` stay. Read at every gesture.
   */
  blockMovePlanner?: BlockMovePlanner;
  /**
   * Optional. Turns on images: paste, drop and an attach button upload through it, and
   * `attachment:` images show from its URLs. Without it the editor is as before (a page still
   * shows an `attachment:` image as its alt text). Fixed for the editor's life, like the
   * extensions.
   */
  images?: DescriptionImages;
  /**
   * Optional, `page` only. What recording blocks can do on this host: start and stop capture,
   * play audio, summarize. With `onRecord`, `/voice` and `/meeting` appear. Whether it is given
   * is fixed for the editor's life; what it holds may change.
   */
  recordingBlock?: RecordingBlockHost;
  /** Optional, `page` only. Shown in place of the empty-page hint while an editable page is blank. */
  emptyState?: ReactNode;
  /** Optional. What the document holds, told after the body loads and when it changes. */
  onContentSummaryChange?: (summary: NoteContentSummary) => void;
  /**
   * Optional, `page` only. A hint drawn on the empty last paragraph of a note that holds a recording
   * block, so typing after the transcript has a visible place. Never stored in the body. May change
   * with the language; an empty text hides it.
   */
  afterRecordingPlaceholder?: string;
  /**
   * Optional, `page` only. Told when a recording block's title is not what it was: after the body
   * loads for a block that already exists, and on every edit of a title. A block that goes away
   * is not told.
   */
  onRecordingTitleChange?: (recordingId: string, title: string) => void;
  /**
   * Optional, `page` only. Enables the document size growth guard and off-path size measurement.
   * Left out by notes and issue descriptions so their behavior stays unchanged. Fixed for the
   * editor's life, like `images` and `recordingBlock`; callbacks are read through a ref.
   */
  sizeLimit?: DescriptionSizeLimit;
};

export type DescriptionSizeLimit = {
  limitBytes?: number;
  warnRatio?: number;
  measureDebounceMs?: number;
  largeInsertBytes?: number;
  onSizeChange?: (size: BodySize) => void;
  onGrowthRefused?: () => void;
  onAcceptedChange?: () => void;
};

/**
 * Without image support an `attachment:` image still shows its placeholder and an `https:` one a
 * link, so a document's `<img>` never makes the webview fetch a third-party host.
 */
const linkImageExtensions = createEditorExtensions({
  imageView: attachmentImageView,
  fileBlockView,
  recordingBlockView,
});
/** A Docs page: the page's own image view (web images stay pictures), with or without uploads. */
const pageImageExtensions = createEditorExtensions({
  imageView: docImageView,
  fileBlockView,
  recordingBlockView,
});

/** Runs a block command at the caret, for a host control outside the editor. */
function runBlockCommand(
  editor: Editor,
  command: EditorCommandId,
  options: { newBlock: boolean } | undefined,
): boolean {
  // A caret the writer never placed sits at the start: the command belongs at the end.
  if (!editor.isFocused && editor.state.selection.from <= 1) {
    editor.view.dispatch(editor.state.tr.setSelection(Selection.atEnd(editor.state.doc)));
  }
  const { selection } = editor.state;
  const atNode = selection instanceof NodeSelection;
  const emptyLine = !atNode && selection.$from.parent.content.size === 0;
  if (atNode || (options?.newBlock === true && !emptyLine)) {
    const at = atNode || selection.$from.depth === 0 ? selection.to : selection.$from.after(1);
    editor
      .chain()
      .insertContentAt(at, { type: "paragraph" })
      .setTextSelection(at + 1)
      .run();
  }
  const { from } = editor.state.selection;
  const ran = runEditorCommand(editor, command, { from, to: from });
  editor.commands.focus();
  return ran;
}

/**
 * True when a blur of the field is really a move into one of its own pickers: focus inside the
 * wrapper, or inside a portaled combobox popup opened by a trigger within the wrapper (the code
 * block's language selector). See `docs/features/docs-bank.md` ("A code block's header is editor
 * chrome, not content").
 */
function leavesEditorField(wrapper: HTMLElement, related: EventTarget | null): boolean {
  if (related instanceof Node && wrapper.contains(related)) return false;
  if (!(related instanceof Element)) return true;
  const popup = related.closest('[data-slot="combobox-content"]');
  if (popup === null) return true;
  const ids = new Set<string>();
  if (popup.id !== "") ids.add(popup.id);
  const list = popup.querySelector('[role="listbox"]');
  if (list?.id) ids.add(list.id);
  for (const trigger of wrapper.querySelectorAll<HTMLElement>("[aria-controls]")) {
    const controls = trigger.getAttribute("aria-controls");
    if (controls !== null && ids.has(controls)) return false;
  }
  return true;
}

/**
 * The issue description: a Tiptap editor over one body. It saves on blur with the revision it
 * loaded, and on a conflict keeps the typed text until the member chooses to reload. It does no I/O
 * itself: the app supplies the body and the save and reload callbacks.
 */
export function DescriptionEditorView({
  body,
  readOnly = false,
  readOnlyNotice,
  onSave,
  onReload,
  onNotify,
  editorHandleRef,
  onDirtyChange,
  heading: hostHeading,
  ariaLabel: hostAriaLabel,
  noun = "description",
  onCollabPort,
  collab,
  onResolveGhostLink,
  presentation = "field",
  onOutlineChange,
  onActiveHeadingChange,
  onInlineTagsChange,
  editorMenus,
  documentLinks,
  documentCreation,
  onTagClick,
  mentionDirectory,
  blockMovePlanner,
  images,
  recordingBlock,
  emptyState,
  onContentSummaryChange,
  afterRecordingPlaceholder,
  onRecordingTitleChange,
  sizeLimit,
}: DescriptionEditorViewProps) {
  const words = useUiCopy().editor.description;
  // One whole sentence per noun: a language agrees the words around it.
  const about = {
    description: {
      frontmatter: words.frontmatterDescription,
      reloadFailed: words.reloadFailedDescription,
      conflict: words.conflictDescription,
    },
    doc: {
      frontmatter: words.frontmatterDoc,
      reloadFailed: words.reloadFailedDoc,
      conflict: words.conflictDoc,
    },
    note: {
      frontmatter: words.frontmatterNote,
      reloadFailed: words.reloadFailedNote,
      conflict: words.conflictNote,
    },
  }[noun];
  const heading = hostHeading === undefined ? words.heading : hostHeading;
  const ariaLabel = hostAriaLabel ?? words.heading;
  const readingAttributes = useReadingAttributes();
  const page = presentation === "page";
  // The recording a session writes into now. `useEditor` keeps the extensions of its first render,
  // so the live guard reads this ref instead of the prop it was configured with.
  const liveRecordingId = useRef<string | null>(null);
  liveRecordingId.current = recordingBlock?.active?.recordingId ?? null;
  // Read through refs for the same reason: the extensions below are fixed at the first render.
  const placeholderText = useRef(afterRecordingPlaceholder);
  placeholderText.current = afterRecordingPlaceholder;
  const sizeLimitRef = useRef(sizeLimit);
  sizeLimitRef.current = sizeLimit;
  // The revision and content the editor started from; a save is skipped when nothing changed.
  const loaded = useRef<{ rev: number; json: string } | null>(null);
  const [ready, setReady] = useState(false);
  const [, setEditableVersion] = useState(0);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  // A blur that arrives while a save is running: the text typed since needs its own save.
  const again = useRef(false);
  // While a conflict is shown, a blur must not send a second doomed save.
  const blocked = useRef(false);
  blocked.current = conflict;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  // The save chain a blur started (it includes the retry a later blur queued), and whether it failed.
  const running = useRef<Promise<void> | null>(null);
  const lastFailed = useRef(false);
  const reportedDirty = useRef(false);
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  // `useEditor` keeps the callbacks of its first render, so it calls through this ref.
  const updated = useRef<() => void>(() => {});
  const selectionMoved = useRef<() => void>(() => {});
  const [pasteIssue, setPasteIssue] = useState<PasteIssue | null>(null);
  // The paste target of `/` Paste as Markdown: null while closed, else what it last had to say.
  const [pasteTarget, setPasteTarget] = useState<{ message: string | null } | null>(null);

  // Document references read the newest port, preview and notifier on every use: the menus and
  // the dialogs outlive the render that created them.
  const documentLinksRef = useRef(documentLinks);
  documentLinksRef.current = documentLinks;
  const documentCreationRef = useRef(documentCreation);
  documentCreationRef.current = documentCreation;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;
  const onTagClickRef = useRef(onTagClick);
  onTagClickRef.current = onTagClick;
  const editorCopy = useUiCopy().editor;
  const codeBlock = useMemo(
    () => CodeBlockSnippet.configure({ labels: codeBlockLabelsFrom(editorCopy) }),
    [editorCopy],
  );
  // Counts the times the whole document was replaced (load, reload): an anchor older than that
  // points into text that is gone.
  const epoch = useRef(0);
  const reference = useMemo(
    () =>
      page && documentLinks !== undefined
        ? createReferenceMenu({
            labels: referenceLabelsFrom(editorCopy),
            getHost: () => ({
              port: documentLinksRef.current,
              epoch: epoch.current,
              ...(documentCreationRef.current === undefined
                ? {}
                : {
                    requestCreation: (title: string) => documentCreationRef.current!.request(title),
                    created: (result: DocumentCreateResult) =>
                      documentCreationRef.current?.linked(result),
                  }),
              notify: (message, kind) => onNotifyRef.current(message, kind),
            }),
          })
        : null,
    // The port itself is read through its ref; only its presence matters.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [page, documentLinks !== undefined],
  );
  const pageTriggers = useMemo(() => {
    const merged: TriggerDefinition[] = [];
    for (const trigger of [
      ...COMMAND_TRIGGER,
      ...(editorMenus?.triggers ?? []),
      ...(reference?.triggers ?? []),
    ]) {
      if (!merged.some((entry) => entry.id === trigger.id)) merged.push(trigger);
    }
    return merged;
  }, [editorMenus?.triggers, reference]);

  // A saved image changes the body: the host's save runs once it is in (the attach button's file
  // picker took the focus, so there may be no blur coming). `save` is set below.
  const saveSoon = useRef<() => void>(() => {});
  const { controller, resolver } = useDescriptionImages(images, {
    onInserted: () => saveSoon.current(),
  });
  const controllerRef = useRef<ImageController | null>(null);
  controllerRef.current = images === undefined ? null : controller;
  // The issue description's schema: with images, `attachment:` images upload and show; without,
  // the stock schema. The Docs page keeps its own list below.
  const fieldExtensions = useMemo(
    () =>
      images === undefined
        ? [...linkImageExtensions, codeBlock, CodeBlockHighlight]
        : [
            ...createEditorExtensions({
              imageView: attachmentImageView,
              fileBlockView,
              recordingBlockView,
            }),
            codeBlock,
            CodeBlockHighlight,
            createImageUploadExtension(() => controllerRef.current),
          ],
    // `useEditor` keeps the extensions of its first render, so later changes could not apply.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const pageExtensions = useMemo(
    () =>
      images === undefined
        ? pageImageExtensions
        : [
            ...createEditorExtensions({
              imageView: docImageView,
              fileBlockView,
              recordingBlockView,
            }),
            createImageUploadExtension(() => controllerRef.current),
          ],
    // `useEditor` keeps the extensions of its first render, so later changes could not apply.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const editor = useEditor({
    // The issue description stays the stock schema (plus the code block header, a view of the
    // node). Only the Docs page gets the typing rules, keyboard menu and trigger detection.
    extensions: page
      ? [
          ...pageExtensions,
          codeBlock,
          CodeBlockHighlight,
          DocsInteractions.configure({ triggers: pageTriggers }),
          // Painted `#tag`s and `@mention`s are decorations: the saved body is untouched.
          DocTagHighlights,
          StampedLine,
          AfterRecordingPlaceholder.configure({ text: () => placeholderText.current ?? "" }),
          mentionDirectory === undefined
            ? MemberMentionView
            : MemberMentionView.configure({ directory: mentionDirectory }),
          ...(recordingBlock === undefined
            ? []
            : [
                RecordingIdGuard,
                // A block being recorded into is never dropped by a key, a paste or a transaction.
                LiveRecordingGuard.configure({ activeId: () => liveRecordingId.current }),
              ]),
          // History never undoes a block move over text another writer changed since.
          BlockMoveUndoGuard.configure({
            onRefused: (kind) =>
              onNotifyRef.current(blockControlsLabelsFrom(editorCopy).undoRefused(kind), "info"),
          }),
          ...(sizeLimit === undefined
            ? []
            : [
                DocSizeGuard.configure({
                  ...(sizeLimit.limitBytes === undefined
                    ? {}
                    : { limitBytes: sizeLimit.limitBytes }),
                  ...(sizeLimit.warnRatio === undefined ? {} : { warnRatio: sizeLimit.warnRatio }),
                  ...(sizeLimit.measureDebounceMs === undefined
                    ? {}
                    : { measureDebounceMs: sizeLimit.measureDebounceMs }),
                  ...(sizeLimit.largeInsertBytes === undefined
                    ? {}
                    : { largeInsertBytes: sizeLimit.largeInsertBytes }),
                  onSizeChange: (size) => sizeLimitRef.current?.onSizeChange?.(size),
                  onGrowthRefused: () => sizeLimitRef.current?.onGrowthRefused?.(),
                  onAcceptedChange: () => sizeLimitRef.current?.onAcceptedChange?.(),
                }),
              ]),
        ]
      : fieldExtensions,
    // The editor renders in the browser only; server rendering would mismatch on hydration.
    immediatelyRender: false,
    content: EMPTY_DOC,
    // Read-only until the stored body arrived: text typed before it would be replaced by it.
    editable: false,
    editorProps: {
      attributes: {
        "aria-label": ariaLabel,
        // The field shares the composer's document styles (`.rumik-md`): a task item draws its
        // checkbox inline with its text and no bullet.
        class: page ? (stylex.props(styles.pageRoot).className ?? "") : "rumik-md",
      },
      // A mention's stored address is reserved and not real: no click may follow it, editable or
      // not. Other links are left to the browser.
      ...(page ? { handleDOMEvents: createMentionDomHandlers() } : {}),
    },
    onUpdate: () => updated.current(),
    onSelectionUpdate: () => selectionMoved.current(),
  });

  const collabRef = useRef(collab);
  collabRef.current = collab;
  const collabActive = collab?.active === true;
  // The newest body the host knows: the revision a detached session's text is based on.
  const bodyRef = useRef(body);
  bodyRef.current = body;
  // Live editing carries the body: a "someone changed this doc" warning from a solo save that lost
  // the handover race is moot, and its Reload would overwrite the live text with a stale body.
  useEffect(() => {
    if (collabActive) setConflict(false);
  }, [collabActive]);
  // Back from OT to solo (offline, or the other editors left): text typed since the detach, and
  // steps that never reached the server, are saved like any solo edit.
  const wasCollabActive = useRef(false);
  useEffect(() => {
    const was = wasCollabActive.current;
    wasCollabActive.current = collabActive;
    if (was && !collabActive) void save();
    // `save` reads only refs and the stable `editor`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [collabActive]);
  const isDirty = (): boolean => {
    // Under OT the text is on the server's path: only unsent steps count as unsaved.
    if (collabRef.current?.active) return collabRef.current.hasUnsynced();
    return (
      editor !== null &&
      loaded.current !== null &&
      JSON.stringify(editor.getJSON()) !== loaded.current.json
    );
  };
  const reportDirty = () => {
    const dirty = isDirty();
    if (dirty === reportedDirty.current) return;
    reportedDirty.current = dirty;
    onDirtyChangeRef.current?.(dirty);
  };
  // The outline last told to the host, so an edit that leaves the headings alone tells nothing.
  const onOutlineChangeRef = useRef(onOutlineChange);
  onOutlineChangeRef.current = onOutlineChange;
  const lastOutline = useRef<string | null>(null);
  const reportOutline = () => {
    const listener = onOutlineChangeRef.current;
    if (editor === null || listener === undefined) return;
    const outline = liveOutline(editor.state.doc);
    const json = JSON.stringify(outline);
    if (json === lastOutline.current) return;
    lastOutline.current = json;
    listener(outline);
  };
  const onActiveHeadingRef = useRef(onActiveHeadingChange);
  onActiveHeadingRef.current = onActiveHeadingChange;
  const lastActiveHeading = useRef<number | null | undefined>(undefined);
  const reportActiveHeading = () => {
    const listener = onActiveHeadingRef.current;
    if (editor === null || listener === undefined) return;
    const index = activeOutlineIndex(editor);
    if (index === lastActiveHeading.current) return;
    lastActiveHeading.current = index;
    listener(index);
  };
  const onInlineTagsChangeRef = useRef(onInlineTagsChange);
  onInlineTagsChangeRef.current = onInlineTagsChange;
  const lastInlineTags = useRef<string | null>(null);
  const reportInlineTags = () => {
    const listener = onInlineTagsChangeRef.current;
    if (editor === null || listener === undefined) return;
    const tags = readInlineTags(editor).map((entry) => entry.tag);
    const json = JSON.stringify(tags);
    if (json === lastInlineTags.current) return;
    lastInlineTags.current = json;
    listener(tags);
  };
  selectionMoved.current = reportActiveHeading;
  updated.current = () => {
    reportDirty();
    reportOutline();
    reportActiveHeading();
    reportInlineTags();
  };
  // The outline follows the section being read, so a scroll of the page or of any element that holds
  // the editor reports it. A scroll elsewhere in the app is ignored.
  const scrolled = useRef<() => void>(() => {});
  scrolled.current = reportActiveHeading;
  useEffect(() => {
    if (editor === null) return;
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(editor.view.dom)) {
        scrolled.current();
      }
    };
    // Scroll events do not bubble, so the listener is on the capture phase, at the document.
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, [editor]);

  const setFrom = (rev: number, content: unknown) => {
    if (editor === null) return;
    // `emitUpdate: false`: loading a version is not an edit. `addToHistory: false`: it is no undo
    // step either, so the first undo cannot return to the empty document the editor held before
    // the body arrived, and after a reload it cannot bring back the text that was discarded
    // (the replaced range drops the older steps). The first load and a reload share this transaction.
    // A replaced document ends any open menu and any paste offer that belonged to the old one.
    epoch.current += 1;
    getSuggestionController(editor)?.reset();
    setPasteIssue(null);
    setPasteTarget(null);
    editor
      .chain()
      .setMeta("addToHistory", false)
      // Loading a stored body may not hold the block a running session writes into yet.
      .setMeta(ALLOW_LIVE_RECORDING_REPLACE, true)
      .setContent(content as Parameters<typeof editor.commands.setContent>[0], {
        emitUpdate: false,
      })
      .run();
    loaded.current = { rev, json: JSON.stringify(editor.getJSON()) };
    reportDirty();
    reportOutline();
    reportActiveHeading();
    reportInlineTags();
  };

  // Load once, when both the editor and the first answer exist. Later answers (another member's
  // save) never overwrite typed text: the next save reports the conflict.
  useEffect(() => {
    if (editor === null || body === undefined || loaded.current !== null) return;
    if (body === null) setFrom(0, EMPTY_DOC);
    else setFrom(body.rev, body.content);
    setReady(true);
    // `setFrom` only closes over `editor`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, body]);

  // Editable follows `readOnly` for the editor's whole life, once the body is in. Going read-only
  // blurs the field while saves are refused, so text typed just before is saved when the editor is
  // editable again (a no-op when nothing changed).
  useEffect(() => {
    if (editor === null || !ready) return;
    editor.setEditable(!readOnly);
    // `setEditable` is no transaction: the block controls read `isEditable` at render, so they are
    // told here, or they would stay on a page that just turned read-only.
    setEditableVersion((version) => version + 1);
    if (!readOnly) void save();
    // `save` reads only refs and the stable `editor`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, ready, readOnly]);

  // Starts a save, or queues one more when a save is running; resolves when the whole chain is done.
  const save = (): Promise<void> => {
    if (inFlight.current) {
      again.current = true;
      return running.current ?? Promise.resolve();
    }
    // `runSave` marks the save in flight before its first await, so the next call sees it.
    const run = runSave();
    running.current = run;
    return run;
  };

  const runSave = async () => {
    if (readOnlyRef.current || editor === null || loaded.current === null || blocked.current) {
      return;
    }
    // OT carries the body: there is no revision to save over.
    if (collabRef.current?.active) return;
    const content = editor.getJSON();
    const json = JSON.stringify(content);
    if (json === loaded.current.json) return;
    inFlight.current = true;
    setSaving(true);
    let failed = false;
    try {
      const result = await onSave({ content, baseRev: loaded.current.rev });
      if (result.status === "saved") {
        loaded.current = { rev: result.rev, json };
        setConflict(false);
      } else {
        failed = true;
        if (result.status === "conflict") {
          setConflict(true);
          getSuggestionController(editor)?.dismiss();
        }
      }
    } catch {
      // The contract is a `failed` result; a callback that throws is treated the same way.
      failed = true;
    } finally {
      inFlight.current = false;
      lastFailed.current = failed;
      setSaving(false);
      reportDirty();
    }
    if (again.current) {
      again.current = false;
      if (!failed) await save();
    }
  };

  saveSoon.current = () => void save();

  const flush = async (): Promise<DescriptionFlushResult> => {
    if (collabRef.current?.active) return await collabRef.current.flush();
    if (!isDirty() && !inFlight.current) return "clean";
    // A conflict or an offline editor cannot save: the text stays only in the editor.
    if (blocked.current || (readOnlyRef.current && isDirty())) return "blocked";
    // Text typed while a save ran, with no blur to queue its own, still needs a save: go again
    // until the editor is clean, or a save fails or hits a conflict. Bounded, so a member who keeps
    // typing cannot hold the navigation forever.
    for (let round = 0; round < 3; round += 1) {
      if (inFlight.current) await (running.current ?? Promise.resolve());
      else await save();
      if (!isDirty() || blocked.current || lastFailed.current) break;
    }
    return isDirty() || blocked.current ? "blocked" : "saved";
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;
  const editorRef = useRef(editor);
  editorRef.current = editor;
  const revealHeading = (index: number): boolean => {
    if (editor === null) return false;
    const pos = headingPosition(editor.state.doc, index);
    if (pos === null) return false;
    // A selection move is not an edit: nothing is saved and no outline is told.
    if (editor.isEditable)
      editor
        .chain()
        .setTextSelection(pos + 1)
        .focus(null, { scrollIntoView: false })
        .run();
    const dom = editor.view.nodeDOM(pos);
    if (dom instanceof HTMLElement) dom.scrollIntoView?.({ block: "start", behavior: "auto" });
    return true;
  };
  const revealRef = useRef(revealHeading);
  revealRef.current = revealHeading;
  const appendPartsRef = useRef<(parts: readonly ParagraphPart[]) => boolean>(() => false);
  appendPartsRef.current = (parts) => {
    const target = editorRef.current;
    if (!target || target.isDestroyed || !target.isEditable || readOnlyRef.current) return false;
    const runs = parts
      .map((part) => ({ code: part.code === true, text: part.text.replace(/\s*\n\s*/g, " ") }))
      .filter((part) => part.text.trim() !== "");
    if (runs.length === 0) return true;
    const { state } = target;
    const codeMark = state.schema.marks.code;
    const nodes = runs.map((run, index) => {
      // Spaces at the edges of the whole paragraph are noise; between runs they are meaning.
      let text = run.text;
      if (index === 0) text = text.trimStart();
      if (index === runs.length - 1) text = text.trimEnd();
      return state.schema.text(text, run.code && codeMark !== undefined ? [codeMark.create()] : []);
    });
    const last = state.doc.lastChild;
    const tr = state.tr;
    if (last !== null && last.type.name === "paragraph" && last.content.size === 0) {
      // The empty paragraph at the end is reused: its start is the document end minus its two tokens.
      tr.insert(state.doc.content.size - 1, nodes);
    } else {
      const paragraph = state.schema.nodes.paragraph;
      if (paragraph === undefined) return false;
      tr.insert(state.doc.content.size, paragraph.create(null, nodes));
    }
    target.view.dispatch(tr);
    // Typed text is saved on blur; a dictated line may land while nothing is focused.
    if (!target.isFocused) saveSoon.current();
    return true;
  };
  const appendParagraphRef = useRef<(text: string) => boolean>(() => false);
  appendParagraphRef.current = (text) => appendPartsRef.current([{ text: text.trim() }]);
  const replaceContentRef = useRef<(content: unknown) => boolean>(() => false);
  replaceContentRef.current = (content) => {
    const target = editorRef.current;
    if (!target || target.isDestroyed || !target.isEditable || readOnlyRef.current) return false;
    // A replacement rewrites the whole text, which would silently drop an image still uploading.
    if (hasUploadInFlight(target)) return false;
    try {
      const next = target.state.schema.nodeFromJSON(content);
      if (next.type.name !== "doc") return false;
      next.check();
      const { state } = target;
      // Its own undo step: closed against what was typed just before and what is typed after.
      const replace = state.tr.replaceWith(0, state.doc.content.size, next.content);
      target.view.dispatch(closeHistory(replace));
      // A plugin can refuse the transaction (the size limit): then nothing was replaced.
      if (target.state.doc === state.doc && !next.content.eq(state.doc.content)) return false;
      target.view.dispatch(closeHistory(target.state.tr));
    } catch {
      return false;
    }
    if (!target.isFocused) saveSoon.current();
    return true;
  };
  // A change made from outside the keyboard: dirty like typed text, and saved right away when
  // no blur will come.
  const editFromOutside = (run: (target: Editor) => boolean): boolean => {
    const target = editorRef.current;
    if (!target || target.isDestroyed || !target.isEditable || readOnlyRef.current) return false;
    const done = run(target);
    if (done && !target.isFocused) saveSoon.current();
    return done;
  };
  const editFromOutsideRef = useRef(editFromOutside);
  editFromOutsideRef.current = editFromOutside;
  useImperativeHandle(
    editorHandleRef,
    () => ({
      isDirty: () => isDirtyRef.current(),
      getText: () => editorRef.current?.getText({ blockSeparator: "\n" }) ?? "",
      focus: () => {
        const editor = editorRef.current;
        if (!editor) return false;
        editor.commands.focus("end");
        return true;
      },
      getContent: () => editorRef.current?.getJSON() ?? null,
      appendParagraph: (text) => appendParagraphRef.current(text),
      appendParagraphParts: (parts) => appendPartsRef.current(parts),
      replaceContent: (content) => replaceContentRef.current(content),
      flush: () => flushRef.current(),
      revealHeading: (index) => revealRef.current(index),
      insertRecordingBlock: (attrs) =>
        editFromOutsideRef.current((target) => insertRecordingBlock(target, attrs)),
      openRecordingSession: (session) =>
        editFromOutsideRef.current((target) => openRecordingSession(target, session)),
      appendRecordingLine: (recordingId, line, session) =>
        editFromOutsideRef.current((target) =>
          appendRecordingLine(target, recordingId, line, session),
        ),
      updateRecordingBlock: (recordingId, patch) =>
        editFromOutsideRef.current((target) => updateRecordingBlock(target, recordingId, patch)),
      replaceRecordingLines: (recordingId, lines, durationMs) =>
        editFromOutsideRef.current((target) =>
          replaceRecordingLines(target, recordingId, lines, durationMs),
        ),
      runCommand: (command, options) =>
        editFromOutsideRef.current((target) => runBlockCommand(target, command, options)),
    }),
    [],
  );

  const onCollabPortRef = useRef(onCollabPort);
  onCollabPortRef.current = onCollabPort;
  // The port of the editor for a collaboration layer, offered once the body is loaded.
  useEffect(() => {
    if (editor === null || !ready) return;
    const port: DescriptionEditorPort = {
      getState: () => editor.state,
      dispatch: (tr) => editor.view.dispatch(tr),
      registerPlugin: (plugin) => editor.registerPlugin(plugin),
      unregisterPlugin: (key) => editor.unregisterPlugin(key),
      onUpdate: (listener) => {
        // `setEditable` also emits `update`, with a transaction that changes nothing: taking it for
        // typing would write a private draft back while it is being published.
        const changed = ({
          transaction,
          appendedTransactions,
        }: {
          transaction: { docChanged: boolean };
          appendedTransactions: { docChanged: boolean }[];
        }) => {
          if (transaction.docChanged || appendedTransactions.some((tr) => tr.docChanged))
            listener();
        };
        editor.on("update", changed);
        return () => {
          editor.off("update", changed);
        };
      },
      getLoaded: () =>
        loaded.current === null
          ? null
          : { rev: loaded.current.rev, content: JSON.parse(loaded.current.json) as unknown },
      isDirty: () =>
        loaded.current !== null && JSON.stringify(editor.getJSON()) !== loaded.current.json,
      notifyChanged: () => reportDirty(),
      rebase: (content) => {
        const current = loaded.current;
        if (current === null) return;
        // Over OT the stored revision moves on without this editor: the text the session held is
        // what the newest stored revision stands for, so a save or an offline draft starts there.
        const latest = bodyRef.current;
        const rev = Math.max(current.rev, latest === undefined ? 0 : (latest?.rev ?? 0));
        loaded.current = { rev, json: JSON.stringify(content) };
        reportDirty();
      },
    };
    onCollabPortRef.current?.(port);
    return () => onCollabPortRef.current?.(null);
    // `reportDirty` reads refs and the stable `editor`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, ready]);

  // A writer activates a `[[Ghost Title]]` (click, or Enter on the selected link) to make it a link
  // to a real doc. The host finds the doc, asks the writer when several match or when it must be
  // created, and answers its key. The ghost it replaces is the one the writer activated: its
  // position is followed through every edit while the host asks, and the key is placed only if
  // that very node is still there, the writer may still write, and the source doc is the same.
  // Nothing falls back to a nearby ghost with the same title.
  const onResolveGhostLinkRef = useRef(onResolveGhostLink);
  onResolveGhostLinkRef.current = onResolveGhostLink;
  const resolvingGhosts = useRef(new Set<string>());
  const ghostNodes = () => {
    const found: { pos: number; attrs: Record<string, unknown> }[] = [];
    editor?.state.doc.descendants((node, pos) => {
      if (node.type.name !== "wikiLink" || node.attrs.kind !== "ghost") return;
      found.push({ pos, attrs: node.attrs });
    });
    return found;
  };
  const activateGhost = (pos: number, title: string) => {
    const resolve = onResolveGhostLinkRef.current;
    if (resolve === undefined || readOnlyRef.current || editor === null) return;
    const node = editor.state.doc.nodeAt(pos);
    if (node?.type.name !== "wikiLink" || node.attrs.kind !== "ghost" || node.attrs.key !== title) {
      return;
    }
    if (resolvingGhosts.current.has(title)) return;
    resolvingGhosts.current.add(title);
    const anchor = trackRange(editor, { from: pos, to: pos + node.nodeSize });
    const startedAt = epoch.current;
    const port = documentLinksRef.current;
    const sourceDocId = port?.sourceDocId;
    const isOriginal = (candidate: { type: { name: string }; attrs: Record<string, unknown> }) =>
      candidate.type.name === "wikiLink" &&
      candidate.attrs.kind === "ghost" &&
      candidate.attrs.key === title;
    void resolve(title)
      .then((key) => {
        if (key === null) return;
        const created = documentCreationRef.current?.takeCreated(key);
        const current = documentLinksRef.current;
        const place = (): string | null => {
          if (editor.isDestroyed || readOnlyRef.current || !editor.isEditable) {
            return words.readOnlyNow;
          }
          if (epoch.current !== startedAt) return words.reloaded;
          if (port !== undefined) {
            if (current === undefined || current.sourceDocId !== sourceDocId) {
              return words.otherDoc;
            }
            if (!current.canInsert()) return words.readOnlyNow;
          }
          const range = nodeAnchor(editor, anchor, isOriginal);
          if (range === null) return words.textChanged;
          const before = editor.state.doc;
          const tr = editor.state.tr.setNodeMarkup(range.from, undefined, {
            ...editor.state.doc.nodeAt(range.from)!.attrs,
            key,
            kind: null,
          });
          closeHistory(tr);
          editor.view.dispatch(tr);
          if (editor.state.doc === before) return words.docFull;
          return null;
        };
        const reason = place();
        if (reason === null) {
          if (created !== undefined) documentCreationRef.current?.linked(created);
          void save();
          return;
        }
        // The doc exists but its link has nowhere to go: the writer keeps a way to it.
        if (created !== undefined && (current ?? port) !== undefined) {
          (current ?? port)!.recoverCreated(created, reason);
        } else {
          onNotify(words.linkNotAdded({ title, reason }), "info");
        }
      })
      .catch(() => onNotify(words.createFailed({ title }), "error"))
      .finally(() => {
        anchor.release();
        resolvingGhosts.current.delete(title);
      });
  };
  const onGhostClick = (event: MouseEvent<HTMLDivElement>) => {
    if (onResolveGhostLinkRef.current === undefined || readOnlyRef.current || editor === null) {
      return;
    }
    const target = event.target as HTMLElement | null;
    const element = target?.closest?.('[data-wiki-link][data-kind="ghost"]') ?? null;
    if (element === null || !editor.view.dom.contains(element)) return;
    event.preventDefault();
    const title = element.getAttribute("data-wiki-link") ?? "";
    const order = Array.from(
      editor.view.dom.querySelectorAll('[data-wiki-link][data-kind="ghost"]'),
    ).indexOf(element);
    const clicked = ghostNodes()[order];
    if (title === "" || clicked === undefined || clicked.attrs.key !== title) return;
    activateGhost(clicked.pos, title);
  };

  // The nearest scrolling ancestor of the page (or the document), read and restored for Back.
  const scroller = (): HTMLElement => {
    for (let node = wrapRef.current?.parentElement ?? null; node; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight) {
        return node;
      }
    }
    return (document.scrollingElement ?? document.documentElement) as HTMLElement;
  };
  const openKeyed = (key: string): boolean => {
    const port = documentLinksRef.current;
    if (port === undefined || editor === null || !isDocumentKey(key)) return false;
    const { from, to } = editor.state.selection;
    const opened = port.open(key, {
      selectionFrom: from,
      selectionTo: to,
      scrollTop: scroller().scrollTop,
    });
    if (!opened) onNotify(words.unavailableNotice, "info");
    return true;
  };
  const onKeyedLinkClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!page || editor === null || event.defaultPrevented || event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    const element = target?.closest?.("[data-wiki-link]:not([data-kind])") ?? null;
    if (element === null || !editor.view.dom.contains(element)) return;
    if (openKeyed(element.getAttribute("data-wiki-link") ?? "")) event.preventDefault();
  };
  // Keyboard: Enter or Space on a focused link (a read-only page), or Enter on a selected link;
  // Mod+Enter also opens the link next to the caret. An open menu keeps its own Enter.
  const onLinkKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!page || editor === null || event.defaultPrevented) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    if (getSuggestionController(editor)?.getSession() != null) return;
    const focused = (event.target as HTMLElement | null)?.closest?.("[data-wiki-link]") ?? null;
    if (focused !== null && editor.view.dom.contains(focused) && focused !== editor.view.dom) {
      const key = focused.getAttribute("data-wiki-link") ?? "";
      const ghost = focused.getAttribute("data-kind") === "ghost";
      event.preventDefault();
      event.stopPropagation();
      if (!ghost) openKeyed(key);
      return;
    }
    if (event.key !== "Enter") return;
    const { selection } = editor.state;
    const mod = event.ctrlKey || event.metaKey;
    const link =
      selection instanceof NodeSelection && selection.node.type.name === "wikiLink"
        ? { node: selection.node, pos: selection.from }
        : mod && selection.empty
          ? ((selection.$from.nodeAfter?.type.name === "wikiLink"
              ? { node: selection.$from.nodeAfter, pos: selection.from }
              : selection.$from.nodeBefore?.type.name === "wikiLink"
                ? {
                    node: selection.$from.nodeBefore,
                    pos: selection.from - selection.$from.nodeBefore.nodeSize,
                  }
                : null) ?? null)
          : null;
    if (link === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (link.node.attrs.kind === "ghost") {
      activateGhost(link.pos, String(link.node.attrs.key));
    } else {
      openKeyed(String(link.node.attrs.key));
    }
  };

  // Under forced colors the Docs page shows a short `Highlight` line beside the block the caret is
  // in, for keyboard focus only: a pointer already shows where it is. In every other theme there is
  // no bar at all (a Notion-style page: caret and block controls only). The line is an overlay of
  // this view, not a node of the document, so it never reaches the editor's DOM or the saved body.
  const wrapRef = useRef<HTMLDivElement>(null);
  const forcedColors = useForcedColors();
  const [cue, setCue] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    if (!page || !forcedColors || editor === null) {
      setCue(null);
      return;
    }
    const target: Editor = editor;
    const NAV_KEYS = new Set([
      "Tab",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      "PageUp",
      "PageDown",
    ]);
    let keyboard = true;
    const onKey = (event: KeyboardEvent) => {
      if (!NAV_KEYS.has(event.key)) return;
      keyboard = true;
      place();
    };
    const onPointer = () => {
      keyboard = false;
      setCue(null);
    };
    function place() {
      const wrap = wrapRef.current;
      if (wrap === null || !target.isFocused || !target.isEditable || !keyboard) {
        setCue(null);
        return;
      }
      const { selection } = target.state;
      const pos = selection.$from.depth === 0 ? selection.from : selection.$from.before(1);
      const block = target.view.nodeDOM(pos);
      if (!(block instanceof HTMLElement)) {
        setCue(null);
        return;
      }
      const top = block.getBoundingClientRect().top - wrap.getBoundingClientRect().top;
      // The cue marks the first line only: it stays short on a long block.
      const lineHeight = Number.parseFloat(getComputedStyle(block).lineHeight);
      const height = Number.isFinite(lineHeight) ? lineHeight : 24;
      setCue((current) =>
        current !== null && current.top === top && current.height === height
          ? current
          : { top, height },
      );
    }
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("resize", place);
    target.on("selectionUpdate", place);
    target.on("update", place);
    target.on("focus", place);
    target.on("blur", place);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("resize", place);
      target.off("selectionUpdate", place);
      target.off("update", place);
      target.off("focus", place);
      target.off("blur", place);
    };
  }, [editor, page, forcedColors]);

  // The keyboard menus of the Docs page. `/` is built in; a host adds the rest (`editorMenus`).
  // The hook leaves the field presentation alone: it gets no editor, so no menu ever opens there.
  const commandActions = editorMenus?.commandActions;
  const commandLabels = editorMenus?.commandLabels;
  const extraProviders = editorMenus?.providers;
  // `/` Paste as Markdown opens the paste target; the ref keeps the provider list stable.
  const choosePaste = useRef<(selection: SuggestionSelection) => void>(() => {});
  // Document references come first, so `@` and `[[` are theirs when a port is given; the host's
  // own providers serve everything else (`#`, or `@` alone when there is no port).
  const composeMentions = editorMenus?.composeMentions;
  const referenceProviders = useMemo(
    () =>
      reference === null
        ? []
        : [
            composeMentions === undefined
              ? reference.documents.mention
              : composeMentions(reference.documents.mention),
            reference.documents.wiki,
          ],
    [reference, composeMentions],
  );
  const referenceActions = reference?.commandActions;
  const recordingHost = useRef(recordingBlock);
  recordingHost.current = recordingBlock;
  const canRecord = recordingBlock?.onRecord !== undefined;
  const mergedActions = useMemo(() => {
    const actions =
      referenceActions === undefined ? commandActions : { ...referenceActions, ...commandActions };
    if (!canRecord) return actions;
    const record =
      (kind: RecordingKind) =>
      ({ editor: target, range }: CommandActionContext) => {
        target.chain().focus().deleteRange(range).run();
        recordingHost.current?.onRecord?.(kind);
      };
    return {
      ...actions,
      "voice-recording": record("voice"),
      "meeting-recording": record("meeting"),
    };
  }, [referenceActions, commandActions, canRecord]);
  const providers = useMemo(() => {
    const merged: SuggestionProvider[] = [
      withPasteMarkdownCommand(
        createCommandProvider({
          actions: mergedActions,
          labels: commandLabelsFrom(editorCopy, commandLabels),
          groupLabels: editorCopy.groups,
          label: editorCopy.menu.commands,
        }),
        (selection) => choosePaste.current(selection),
        editorCopy.menu,
      ),
      ...referenceProviders,
    ];
    // A trigger is served by the first provider that lists it. A host provider whose triggers are
    // all served already (People on `@`, which the composite of documents and people covers) can
    // never answer, so it is left out instead of sitting behind the composite.
    for (const provider of extraProviders ?? []) {
      if (merged.includes(provider)) continue;
      const covered = provider.triggers.every((trigger) =>
        merged.some((entry) => entry.triggers.includes(trigger)),
      );
      if (!covered) merged.push(provider);
    }
    return merged;
  }, [editorCopy, mergedActions, commandLabels, referenceProviders, extraProviders]);
  const pickerMessages = useMemo(() => pickerMessagesFrom(editorCopy), [editorCopy]);
  const menu = useEditorSuggestions(page ? editor : null, providers, {
    messages: pickerMessages,
  });
  // A host that changes which menus exist after the editor was created.
  const triggerKey = pageTriggers.map((trigger) => trigger.id).join("|");
  useEffect(() => {
    if (!page) return;
    getSuggestionController(editor)?.setTriggers(pageTriggers);
    // `triggerKey` stands for the ids of `pageTriggers`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, page, triggerKey]);

  // A click on a `#tag` goes to the host's latest handler. The editor keeps the handler it was
  // given once, so a stable forwarder is set here and reads the ref; without a host handler the
  // tag is painted and a click does nothing.
  const hasTagClick = onTagClick !== undefined;
  useEffect(() => {
    if (!page || editor === null || editor.isDestroyed) return;
    setTagClickHandler(
      editor,
      hasTagClick ? (tag, click) => onTagClickRef.current?.(tag, click) : undefined,
    );
  }, [editor, page, hasTagClick]);

  // Names painted on mentions follow the directory the host holds now (a rename, a removal, the
  // replica finishing). A repaint only: no document change, no history step, nothing to save.
  const paintedDirectory = useRef<{
    editor: Editor;
    directory: MentionDirectory | undefined;
  } | null>(null);
  useEffect(() => {
    if (!page || editor === null || editor.isDestroyed) return;
    const last = paintedDirectory.current;
    if (last?.editor === editor && last.directory === mentionDirectory) return;
    paintedDirectory.current = { editor, directory: mentionDirectory };
    setMentionViewDirectory(editor, mentionDirectory);
  }, [editor, page, mentionDirectory]);

  // An open menu ends with the document it was opened for and with the right to write: a switch
  // of source doc or a lost write access dismisses it, so a stale row can never be committed.
  const linkSourceId = documentLinks?.sourceDocId;
  const linkWritable = documentLinks?.canInsert() ?? true;
  useEffect(() => {
    if (!page || editor === null) return;
    getSuggestionController(editor)?.dismiss();
  }, [editor, page, linkSourceId, linkWritable]);

  // Each reader sees the title they may read for a `[[DOC-42]]`: the document stores the key (and
  // an alias the writer typed), never a title. A key the viewer cannot read, or that no longer
  // exists, reads as a neutral "unavailable". While the replica loads, show only the key.
  // The nodes are atoms the editor never reads back, so their text and attributes are set here,
  // after each change of the document, without touching the saved body.
  const labelUnavailable = words.unavailableDoc;
  const decorateLinks = () => {
    if (!page || editor === null || editor.isDestroyed) return;
    const port = documentLinksRef.current;
    const writable = editor.isEditable;
    for (const element of editor.view.dom.querySelectorAll<HTMLElement>("[data-wiki-link]")) {
      const key = element.getAttribute("data-wiki-link") ?? "";
      const ghost = element.getAttribute("data-kind") === "ghost";
      element.setAttribute("role", "link");
      // A read-only page has no caret to select a link with: its links take the tab key.
      if (writable) element.removeAttribute("tabindex");
      else element.setAttribute("tabindex", "0");
      if (ghost) {
        element.setAttribute(
          "aria-disabled",
          String(!(writable && onResolveGhostLink !== undefined)),
        );
        continue;
      }
      if (port === undefined || !isDocumentKey(key) || element.hasAttribute("data-label")) continue;
      const described = port.ready() ? port.describe(key) : undefined;
      const shown =
        described?.state === "available" ? described.title : described ? labelUnavailable : key;
      if (element.textContent !== shown) element.textContent = shown;
      if (described?.state === "available") {
        element.removeAttribute("data-unavailable");
        element.setAttribute("title", `${key} · ${described.scopeLabel}`);
      } else {
        element.setAttribute("data-unavailable", "");
        element.removeAttribute("title");
      }
    }
  };
  const decorateRef = useRef(decorateLinks);
  decorateRef.current = decorateLinks;
  useEffect(() => {
    if (!page || editor === null) return;
    const run = ({ transaction }: { transaction?: { docChanged: boolean } } = {}) => {
      if (transaction === undefined || transaction.docChanged) decorateRef.current();
    };
    editor.on("transaction", run);
    return () => {
      editor.off("transaction", run);
    };
  }, [editor, page]);
  // The port was rebuilt (a rename, a revoke, the replica finishing) or the page changed mode.
  useEffect(() => {
    decorateRef.current();
  }, [editor, page, ready, readOnly, documentLinks]);

  // Back from a followed link: the caret and scroll position the writer left, once per load.
  const restoredFor = useRef<Editor | null>(null);
  useEffect(() => {
    if (!page || editor === null || !ready || restoredFor.current === editor) return;
    const port = documentLinksRef.current;
    if (port === undefined) return;
    restoredFor.current = editor;
    const position = port.takePosition();
    if (position === null) return;
    const size = editor.state.doc.content.size;
    const clamp = (value: number) => Math.max(0, Math.min(value, size));
    const chain = editor
      .chain()
      .setTextSelection({ from: clamp(position.selectionFrom), to: clamp(position.selectionTo) });
    if (editor.isEditable) chain.focus(null, { scrollIntoView: false });
    chain.run();
    scroller().scrollTop = position.scrollTop;
    // `scroller` reads only the wrapper.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, page, ready]);

  // The empty-page hint: shown only when an editable page holds a single empty paragraph (never
  // over an empty heading, list, quote or code block, and never during an active IME composition).
  const hintId = useId();
  const [empty, setEmpty] = useState(false);
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    if (!page || editor === null) return;
    const target: Editor = editor;
    const isBlankParagraph = () => {
      const { doc } = target.state;
      return (
        doc.childCount === 1 &&
        doc.firstChild?.type.name === "paragraph" &&
        doc.firstChild.content.size === 0
      );
    };
    const sync = () => {
      setEmpty(isBlankParagraph());
      setComposing(target.view.composing);
    };
    const onCompositionStart = () => setComposing(true);
    const onCompositionEnd = () => {
      setComposing(false);
      queueMicrotask(() => setEmpty(isBlankParagraph()));
    };
    const dom = target.view.dom;
    sync();
    target.on("transaction", sync);
    dom.addEventListener("compositionstart", onCompositionStart);
    dom.addEventListener("compositionend", onCompositionEnd);
    return () => {
      target.off("transaction", sync);
      dom.removeEventListener("compositionstart", onCompositionStart);
      dom.removeEventListener("compositionend", onCompositionEnd);
    };
  }, [editor, page]);
  const blank = page && ready && !readOnly && empty && !composing;
  const startVisible = blank && emptyState !== undefined;
  const hintVisible = blank && emptyState === undefined;

  const summaryListener = useRef(onContentSummaryChange);
  summaryListener.current = onContentSummaryChange;
  useEffect(() => {
    if (editor === null || !ready) return;
    const target: Editor = editor;
    let reported = "";
    const report = () => {
      if (summaryListener.current === undefined) return;
      const summary = noteContentSummary(target.state.doc);
      const next = JSON.stringify(summary);
      if (next === reported) return;
      reported = next;
      summaryListener.current(summary);
    };
    report();
    target.on("transaction", report);
    return () => {
      target.off("transaction", report);
    };
  }, [editor, ready]);
  const titleListener = useRef(onRecordingTitleChange);
  titleListener.current = onRecordingTitleChange;
  useEffect(() => {
    if (editor === null || !ready) return;
    const target: Editor = editor;
    const told = new Map<string, string>();
    const report = () => {
      const listener = titleListener.current;
      if (listener === undefined) return;
      target.state.doc.descendants((node) => {
        if (node.type.name !== RECORDING_BLOCK_NAME) return node.isBlock && !node.isLeaf;
        const { recordingId, title } = recordingAttrs(node.attrs);
        if (told.get(recordingId) !== title) {
          told.set(recordingId, title);
          listener(recordingId, title);
        }
        return false;
      });
    };
    // Moving the cursor cannot rename a recording: only a changed document is read again.
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (transaction.docChanged) report();
    };
    report();
    target.on("transaction", onTransaction);
    return () => {
      target.off("transaction", onTransaction);
    };
  }, [editor, ready]);
  const recordingContext = useMemo(
    () => ({ host: recordingBlock ?? {}, readOnly: readOnly || !ready }),
    [recordingBlock, readOnly, ready],
  );
  useEffect(() => {
    if (editor === null || !hintVisible) return;
    const dom = editor.view.dom;
    dom.setAttribute("aria-describedby", hintId);
    return () => dom.removeAttribute("aria-describedby");
  }, [editor, hintVisible, hintId]);

  // Paste as Markdown is an explicit `/` command. Ordinary paste and Ctrl/Cmd+Shift+V stay the
  // browser's and Tiptap's. The command removes the typed `/query`, then opens a paste target that
  // takes a real paste event (no clipboard permission). The whole fragment is parsed before the
  // selection is touched, so an unsupported construct changes nothing and offers the text as is.
  const closePasteTarget = (refocus: boolean) => {
    setPasteTarget(null);
    if (refocus && editor !== null && !editor.isDestroyed) editor.commands.focus();
  };
  choosePaste.current = ({ editor: target, range }) => {
    if (!target.isEditable || readOnlyRef.current) return;
    // The trigger text goes first, so the target arms on a settled document.
    target.chain().deleteRange(range).run();
    setPasteTarget({ message: null });
  };
  const pasteIntoTarget = (text: string) => {
    if (editor === null || !editor.isEditable) return closePasteTarget(false);
    const result = pasteMarkdown(editor, text);
    switch (result.status) {
      case "inserted":
        setPasteIssue(null);
        closePasteTarget(false);
        if (result.ignoredFrontmatter) {
          onNotify(about.frontmatter, "info");
        }
        return;
      case "unsupported":
        setPasteIssue({
          text,
          reason: words.unsupported({ construct: result.construct, line: result.line }),
        });
        return closePasteTarget(true);
      case "rejected":
        setPasteIssue({ text, reason: words.rejected });
        return closePasteTarget(true);
      case "too-large":
        onNotify(words.tooLarge, "error");
        return closePasteTarget(true);
      case "read-only":
        return closePasteTarget(false);
      default:
        // Nothing usable on the clipboard: stay, so the writer can copy again.
        setPasteTarget({ message: words.emptyClipboard });
    }
  };
  // The target ends with the document it was opened for: an edit, another document, the caret
  // returning to the page, or the page turning read-only.
  const pasteOpen = pasteTarget !== null;
  useEffect(() => {
    if (editor === null || !pasteOpen) return;
    const end = () => setPasteTarget(null);
    editor.on("update", end);
    editor.on("focus", end);
    return () => {
      editor.off("update", end);
      editor.off("focus", end);
    };
  }, [editor, pasteOpen]);
  useEffect(() => {
    if (readOnly) setPasteTarget(null);
  }, [readOnly]);
  const pasteAsText = () => {
    if (editor === null || pasteIssue === null) return;
    if (pasteLiteral(editor, pasteIssue.text)) setPasteIssue(null);
  };

  // A click below the last line, in the blank part of the page, puts the caret at the end. The
  // schema's trailing paragraph keeps a place to type after a closing table or rule. Focusing alone
  // changes nothing, so a body is only saved once it was edited.
  const onPageClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!page || editor === null || !editor.isEditable) return;
    if (editor.view.dom.contains(event.target as Node)) return;
    if (
      (event.target as HTMLElement).closest(
        "button, a, input, select, textarea, [data-block-controls], [data-table-controls]",
      )
    ) {
      return;
    }
    const wrapLeft = wrapRef.current?.getBoundingClientRect().left;
    if (wrapLeft !== undefined && event.clientX < wrapLeft) return;
    editor.commands.focus("end");
  };

  const reload = async () => {
    if (inFlight.current) return;
    const fresh = await onReload();
    // A failed reload keeps the typed text: discarding it for nothing would lose the member's work.
    if (fresh === undefined) {
      onNotify(about.reloadFailed, "error");
      return;
    }
    if (fresh === null) setFrom(0, EMPTY_DOC);
    else setFrom(fresh.rev, fresh.content);
    setConflict(false);
    onNotify(words.discarded, "info");
  };

  // The margin the block controls hang in. The text, hint and cue do not move with it: the cue sits
  // a fixed distance before the text, between the text and the controls.
  const gutter = page && blockMovePlanner !== undefined ? BLOCK_GUTTER : 0;

  // The attach button: under a field, but above a page, whose wrapper reaches 60vh with 35vh of
  // room below the last line, which would push a button under it out of sight.
  const imageTools =
    images === undefined || readOnly ? null : (
      <div {...stylex.props(styles.tools)}>
        <AttachFileButton
          disabled={!ready}
          refusal={images.unavailable}
          onRefused={images.notify}
          onFiles={(files) => {
            if (editor === null) return;
            void uploadFiles(editor, controller, files, editor.state.selection.to);
          }}
        />
      </div>
    );

  return (
    <section {...stylex.props(styles.section, readingRootStyle)} {...readingAttributes}>
      {heading === null ? null : <h2 {...stylex.props(styles.title)}>{heading}</h2>}
      {page ? imageTools : null}
      {/* The editor inside takes the keys; the wrapper only listens for its blur and empty clicks. */}
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        ref={wrapRef}
        {...stylex.props(
          page ? styles.pageWrap : styles.editor,
          page && readOnly && styles.pageWrapReadOnly,
        )}
        data-presentation={presentation}
        data-selectable=""
        aria-busy={!ready}
        onBlur={(event) => {
          if (!leavesEditorField(event.currentTarget, event.relatedTarget)) return;
          void save();
        }}
        onClick={(event) => {
          onGhostClick(event);
          onKeyedLinkClick(event);
          onPageClick(event);
        }}
        onKeyDownCapture={onLinkKeyDown}
        onKeyDown={(event) => {
          // An open menu used the Escape itself (the editor already prevented it): the field stays.
          if (event.defaultPrevented) return;
          if (
            page &&
            editor !== null &&
            editor.isEditable &&
            editorMenus?.openUrlLink !== undefined &&
            (event.metaKey || event.ctrlKey) &&
            !event.altKey &&
            !event.shiftKey &&
            event.key.toLowerCase() === "k"
          ) {
            if (editorMenus.openUrlLink(editor)) {
              event.preventDefault();
              event.stopPropagation();
              return;
            }
          }
          // Esc leaves the field (which saves) instead of closing the peek over unsaved text.
          if (!isPlainEscape(event)) return;
          event.preventDefault();
          (event.target as HTMLElement).blur();
        }}
      >
        <RecordingBlockContext.Provider value={recordingContext}>
          <ImageUrlsProvider value={resolver}>
            {page && blockMovePlanner !== undefined ? (
              // Mounted for as long as the host gives a planner (it is created once per editor), so
              // the editor's DOM never moves when the page turns read-only: the controls draw nothing
              // for a read-only editor. A host with no planner gets no controls at all (fail closed).
              <BlockControls editor={editor} planner={blockMovePlanner} gutter={gutter}>
                <EditorContent editor={editor} />
              </BlockControls>
            ) : (
              <EditorContent editor={editor} />
            )}
          </ImageUrlsProvider>
        </RecordingBlockContext.Provider>
        {/* Beside the editor, not around it: it draws over the tables and needs no planner. */}
        {page ? <TableControls editor={editor} /> : null}
        {startVisible ? emptyState : null}
        {hintVisible ? (
          <p id={hintId} data-testid="empty-page-hint" {...stylex.props(styles.hint)}>
            {images === undefined ? words.hint : words.hintImage}
          </p>
        ) : null}
        {page && forcedColors && cue !== null ? (
          <span
            aria-hidden="true"
            data-testid="active-block-cue"
            {...stylex.props(styles.cue)}
            style={{
              height: cue.height - 4,
              left: -CUE_OFFSET,
              top: cue.top + 2,
            }}
          />
        ) : null}
      </div>
      {page ? null : imageTools}
      {page ? <EditorSuggestionPopup menu={menu} /> : null}
      {page && pasteTarget !== null ? (
        <MarkdownPasteTarget
          shortcut={pasteShortcut()}
          message={pasteTarget.message}
          onPaste={pasteIntoTarget}
          onCancel={() => closePasteTarget(true)}
        />
      ) : null}
      {pasteIssue !== null ? (
        <p role="alert" {...stylex.props(styles.notice)}>
          {pasteIssue.reason} {words.nothingPasted}
          <Button size="sm" variant="outline" onClick={pasteAsText}>
            {words.pasteAsText}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setPasteIssue(null)}>
            {words.dismiss}
          </Button>
        </p>
      ) : null}
      {conflict ? (
        <p role="alert" {...stylex.props(styles.notice)}>
          {about.conflict}
          <Button size="sm" variant="outline" disabled={saving} onClick={() => void reload()}>
            {words.reload}
          </Button>
        </p>
      ) : saving ? (
        <p {...stylex.props(styles.saving)}>{words.saving}</p>
      ) : readOnly && readOnlyNotice !== undefined ? (
        <p {...stylex.props(styles.saving)}>{readOnlyNotice}</p>
      ) : null}
    </section>
  );
}
