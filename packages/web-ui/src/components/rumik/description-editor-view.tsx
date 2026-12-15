import * as stylex from "@stylexjs/stylex";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import {
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type Ref,
} from "react";
import { editorExtensions } from "@rumik/markdown";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
import { headingPosition, liveOutline, type DocOutlineEntry } from "./docs/doc-outline";
import type { EditorCommandActions, EditorCommandLabels } from "./docs/editor-commands";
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
import { defaultTriggers, type TriggerDefinition } from "./docs/editor-triggers";

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: "8px" },
  title: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  editor: {
    borderColor: { ":focus-within": v5.line2, default: v5.line },
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontSize: "13.5px",
    minHeight: "96px",
    padding: "8px 10px",
  },
  // The Docs page: the text is the page, so no frame, radius, inset or focus shadow. The wrapper
  // grows through the viewport, so a click below the last line still lands in the document.
  pageWrap: {
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "text",
    display: "flex",
    flexDirection: "column",
    fontSize: "16px",
    lineHeight: 1.6,
    minHeight: "60vh",
    paddingBottom: "35vh",
    position: "relative",
  },
  // The editable root of the Docs page. The browser focus ring and the desktop `:focus-visible`
  // rule are replaced by the caret and the active-block cue.
  pageRoot: {
    flex: "1 1 auto",
    outline: "none",
    outlineStyle: "none",
  },
  cue: {
    backgroundColor: { default: v5Accent.acc, "@media (forced-colors: active)": "Highlight" },
    borderRadius: "1px",
    left: "-16px",
    pointerEvents: "none",
    position: "absolute",
    width: "2px",
  },
  // The empty-page hint is an overlay of this view, never a node of the document: it sits on the
  // first line, takes no pointer event and is gone as soon as there is anything to read.
  hint: {
    color: v5.ink3,
    left: 0,
    margin: 0,
    pointerEvents: "none",
    position: "absolute",
    right: 0,
    top: 0,
    userSelect: "none",
  },
  notice: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: "12.5px",
    gap: "8px",
    margin: 0,
  },
  saving: { color: v5.ink3, fontSize: "11.5px", margin: 0 },
});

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
  flush(): Promise<DescriptionFlushResult>;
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
  /** What the body is called in the member's messages (`description`, `doc`). Default `description`. */
  noun?: string;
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
  /** Optional, `page` only. Plugs more menus (`@`, `#`, `[[`) into the editor; see {@link DescriptionEditorMenus}. */
  editorMenus?: DescriptionEditorMenus;
};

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
  heading = "Description",
  ariaLabel = "Description",
  noun = "description",
  onCollabPort,
  collab,
  onResolveGhostLink,
  presentation = "field",
  onOutlineChange,
  editorMenus,
}: DescriptionEditorViewProps) {
  const page = presentation === "page";
  // The revision and content the editor started from; a save is skipped when nothing changed.
  const loaded = useRef<{ rev: number; json: string } | null>(null);
  const [ready, setReady] = useState(false);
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
  const [pasteIssue, setPasteIssue] = useState<PasteIssue | null>(null);
  // The paste target of `/` Paste as Markdown: null while closed, else what it last had to say.
  const [pasteTarget, setPasteTarget] = useState<{ message: string | null } | null>(null);

  const editor = useEditor({
    // The issue description stays the stock schema. Only the Docs page gets the typing rules,
    // keyboard menu and trigger detection.
    extensions: page
      ? [
          ...editorExtensions,
          DocsInteractions.configure({
            triggers: [...COMMAND_TRIGGER, ...(editorMenus?.triggers ?? [])],
          }),
        ]
      : editorExtensions,
    // The editor renders in the browser only; server rendering would mismatch on hydration.
    immediatelyRender: false,
    content: EMPTY_DOC,
    // Read-only until the stored body arrived: text typed before it would be replaced by it.
    editable: false,
    editorProps: {
      attributes: {
        "aria-label": ariaLabel,
        ...(page ? { class: stylex.props(styles.pageRoot).className ?? "" } : {}),
      },
    },
    onUpdate: () => updated.current(),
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
  updated.current = () => {
    reportDirty();
    reportOutline();
  };

  const setFrom = (rev: number, content: unknown) => {
    if (editor === null) return;
    // `emitUpdate: false`: loading a version is not an edit. `addToHistory: false`: it is no undo
    // step either, so the first undo cannot return to the empty document the editor held before
    // the body arrived, and after a reload it cannot bring back the text that was discarded
    // (the replaced range drops the older steps). The first load and a reload share this transaction.
    // A replaced document ends any open menu and any paste offer that belonged to the old one.
    getSuggestionController(editor)?.reset();
    setPasteIssue(null);
    setPasteTarget(null);
    editor
      .chain()
      .setMeta("addToHistory", false)
      .setContent(content as Parameters<typeof editor.commands.setContent>[0], {
        emitUpdate: false,
      })
      .run();
    loaded.current = { rev, json: JSON.stringify(editor.getJSON()) };
    reportDirty();
    reportOutline();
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
        if (result.status === "conflict") setConflict(true);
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
  useImperativeHandle(
    editorHandleRef,
    () => ({
      isDirty: () => isDirtyRef.current(),
      getText: () => editorRef.current?.getText({ blockSeparator: "\n" }) ?? "",
      flush: () => flushRef.current(),
      revealHeading: (index) => revealRef.current(index),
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
        editor.on("update", listener);
        return () => {
          editor.off("update", listener);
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

  // A writer clicks a `[[Ghost Title]]` to make it a link to a real doc. The ghost is found by its
  // order among the ghosts of the text (the DOM carries no positions), and its node is rewritten
  // in place, as an ordinary edit: a solo save or the OT session carries it to the server.
  const onResolveGhostLinkRef = useRef(onResolveGhostLink);
  onResolveGhostLinkRef.current = onResolveGhostLink;
  const resolvingGhosts = useRef(new Set<string>());
  const ghostNodes = (title?: string) => {
    const found: { pos: number; attrs: Record<string, unknown> }[] = [];
    editor?.state.doc.descendants((node, pos) => {
      if (node.type.name !== "wikiLink" || node.attrs.kind !== "ghost") return;
      if (title === undefined || node.attrs.key === title) found.push({ pos, attrs: node.attrs });
    });
    return found;
  };
  const onGhostClick = (event: MouseEvent<HTMLDivElement>) => {
    const resolve = onResolveGhostLinkRef.current;
    if (resolve === undefined || readOnlyRef.current || editor === null) return;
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
    if (resolvingGhosts.current.has(title)) return;
    resolvingGhosts.current.add(title);
    void resolve(title)
      .then((key) => {
        if (key === null || readOnlyRef.current) return;
        // The text may have changed while the doc was created: take the closest ghost of the title.
        const candidate = ghostNodes(title).sort(
          (a, b) => Math.abs(a.pos - clicked.pos) - Math.abs(b.pos - clicked.pos),
        )[0];
        if (candidate === undefined) return;
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(candidate.pos, undefined, {
            ...candidate.attrs,
            key,
            kind: null,
          }),
        );
        void save();
      })
      .catch(() => onNotify(`Could not create the doc for [[${title}]].`, "error"))
      .finally(() => resolvingGhosts.current.delete(title));
  };

  // The Docs page shows a short accent line beside the block the caret is in, for keyboard focus
  // only: a pointer already shows where it is. The line is an overlay of this view, not a node of
  // the document, so it never reaches the editor's DOM or the saved body.
  const wrapRef = useRef<HTMLDivElement>(null);
  const [cue, setCue] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    if (!page || editor === null) return;
    const target: Editor = editor;
    let keyboard = true;
    const onKey = (event: KeyboardEvent) => {
      // A bare modifier is not navigation.
      if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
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
    target.on("selectionUpdate", place);
    target.on("update", place);
    target.on("focus", place);
    target.on("blur", place);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
      target.off("selectionUpdate", place);
      target.off("update", place);
      target.off("focus", place);
      target.off("blur", place);
    };
  }, [editor, page]);

  // The keyboard menus of the Docs page. `/` is built in; a host adds the rest (`editorMenus`).
  // The hook leaves the field presentation alone: it gets no editor, so no menu ever opens there.
  const commandActions = editorMenus?.commandActions;
  const commandLabels = editorMenus?.commandLabels;
  const extraProviders = editorMenus?.providers;
  // `/` Paste as Markdown opens the paste target; the ref keeps the provider list stable.
  const choosePaste = useRef<(selection: SuggestionSelection) => void>(() => {});
  const providers = useMemo(
    () => [
      withPasteMarkdownCommand(
        createCommandProvider({ actions: commandActions, labels: commandLabels }),
        (selection) => choosePaste.current(selection),
      ),
      ...(extraProviders ?? []),
    ],
    [commandActions, commandLabels, extraProviders],
  );
  const menu = useEditorSuggestions(page ? editor : null, providers);
  // A host that changes which menus exist after the editor was created.
  const extraTriggers = editorMenus?.triggers;
  const triggerKey = extraTriggers?.map((trigger) => trigger.id).join("|") ?? "";
  useEffect(() => {
    if (!page) return;
    getSuggestionController(editor)?.setTriggers([...COMMAND_TRIGGER, ...(extraTriggers ?? [])]);
    // `triggerKey` stands for the ids of `extraTriggers`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, page, triggerKey]);

  // The empty-page hint: shown while an editable page holds nothing, and gone with the first
  // character, block or pasted line. Reading `isEmpty` after every transaction also covers undo,
  // a remote step and a reload.
  const hintId = useId();
  const [empty, setEmpty] = useState(false);
  useEffect(() => {
    if (!page || editor === null) return;
    const target: Editor = editor;
    const sync = () => setEmpty(target.isEmpty);
    sync();
    target.on("transaction", sync);
    return () => {
      target.off("transaction", sync);
    };
  }, [editor, page]);
  const hintVisible = page && ready && !readOnly && empty;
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
          onNotify(
            `The front matter was not applied: it never changes the ${noun}'s title, tags or access.`,
            "info",
          );
        }
        return;
      case "unsupported":
        setPasteIssue({
          text,
          reason: `This Markdown uses ${result.construct} (line ${result.line}), which the editor cannot show.`,
        });
        return closePasteTarget(true);
      case "rejected":
        setPasteIssue({ text, reason: "The editor could not take this Markdown." });
        return closePasteTarget(true);
      case "too-large":
        onNotify("That is too large to paste as Markdown (512 KiB at most).", "error");
        return closePasteTarget(true);
      case "read-only":
        return closePasteTarget(false);
      default:
        // Nothing usable on the clipboard: stay, so the writer can copy again.
        setPasteTarget({ message: "The clipboard has no text to paste." });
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
    if ((event.target as HTMLElement).closest("button, a, input, select, textarea")) return;
    editor.commands.focus("end");
  };

  const reload = async () => {
    if (inFlight.current) return;
    const fresh = await onReload();
    // A failed reload keeps the typed text: discarding it for nothing would lose the member's work.
    if (fresh === undefined) {
      onNotify(`Could not reload the ${noun}. Try again.`, "error");
      return;
    }
    if (fresh === null) setFrom(0, EMPTY_DOC);
    else setFrom(fresh.rev, fresh.content);
    setConflict(false);
    onNotify("Your edits were discarded.", "info");
  };

  return (
    <section {...stylex.props(styles.section)}>
      {heading === null ? null : <h2 {...stylex.props(styles.title)}>{heading}</h2>}
      <div
        ref={wrapRef}
        {...stylex.props(page ? styles.pageWrap : styles.editor)}
        data-presentation={presentation}
        aria-busy={!ready}
        onBlur={() => void save()}
        onClick={(event) => {
          onGhostClick(event);
          onPageClick(event);
        }}
        onKeyDown={(event) => {
          // An open menu used the Escape itself (the editor already prevented it): the field stays.
          if (event.defaultPrevented) return;
          // Esc leaves the field (which saves) instead of closing the peek over unsaved text.
          if (event.key !== "Escape") return;
          event.preventDefault();
          (event.target as HTMLElement).blur();
        }}
      >
        <EditorContent editor={editor} />
        {hintVisible ? (
          <p id={hintId} data-testid="empty-page-hint" {...stylex.props(styles.hint)}>
            Type / for commands
          </p>
        ) : null}
        {page && cue !== null ? (
          <span
            aria-hidden="true"
            data-testid="active-block-cue"
            {...stylex.props(styles.cue)}
            style={{ height: cue.height - 4, top: cue.top + 2 }}
          />
        ) : null}
      </div>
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
          {pasteIssue.reason} Nothing was pasted.
          <Button size="sm" variant="outline" onClick={pasteAsText}>
            Paste as text
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setPasteIssue(null)}>
            Dismiss
          </Button>
        </p>
      ) : null}
      {conflict ? (
        <p role="alert" {...stylex.props(styles.notice)}>
          Someone changed this {noun}. Reload it to see their version.
          <Button size="sm" variant="outline" disabled={saving} onClick={() => void reload()}>
            Reload
          </Button>
        </p>
      ) : saving ? (
        <p {...stylex.props(styles.saving)}>Saving…</p>
      ) : readOnly && readOnlyNotice !== undefined ? (
        <p {...stylex.props(styles.saving)}>{readOnlyNotice}</p>
      ) : null}
    </section>
  );
}
