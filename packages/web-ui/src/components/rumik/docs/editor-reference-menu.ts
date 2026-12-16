/**
 * The document reference menus of the Docs editor (Layer 3): `@`, `[[`, `/link-document` and
 * `/new`, over a {@link DocumentLinksPort}. The editor view builds one when it is given a port:
 *
 *   const menu = createReferenceMenu({ getHost });
 *   // menu.triggers      the `mention` and `wiki` triggers
 *   // menu.providers     one provider per trigger (`@` may be composed with people, see below)
 *   // menu.commandActions the `/link-document` and `/new` handlers
 *
 * What it guarantees:
 *
 * - Choosing a doc inserts a `wikiLink` that stores the key only. The title shown is read per
 *   viewer by the view; nothing here copies a title into the text. Only an alias the writer typed
 *   (`[[Runbook|the runbook`) is stored, and it is theirs.
 * - Creating is a separate row, never a side effect: `Create “Runbook”` opens the host's preview
 *   (title, place and visibility, same-title docs first). Nothing is written until the writer
 *   confirms there, and the typed text stays until the link replaces it.
 * - The link replaces the typed range only if the original text is still where it was, the writer
 *   may still write, and the source doc is unchanged. Otherwise nothing is replaced, and a doc that
 *   was already created is handed to the port's recovery (`recoverCreated`).
 * - A menu never commits a doc the viewer can no longer read (`describe` is checked at commit).
 *
 * People: `@` may show people beside documents. The host passes `composeMentions` to the view, which
 * receives the documents provider and returns the composite (see `composeSuggestionProviders`).
 */
import { closeHistory } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { FilePlus, FileText, Loader } from "lucide-react";
import { createElement } from "react";
import type { DocRange, EditorCommandActions } from "./editor-commands";
import {
  cleanNewDocTitle,
  isCreatableTitle,
  type DocumentCreateResult,
  type DocumentLinkEntry,
  type DocumentLinksPort,
} from "./editor-document-links";
import { rangeText, textAnchor, trackRange } from "./editor-link-anchor";
import { defineSuggestionProvider, type SuggestionProvider } from "./editor-suggestions";
import { defaultTriggers, type TriggerDefinition } from "./editor-triggers";

/** What the menus read from the view, on every call, so they never hold a stale port. */
export type ReferenceHost = {
  /** The current port, or `undefined` while the host has none. */
  port: DocumentLinksPort | undefined;
  /** Changes whenever the whole document is replaced (load, reload): an old anchor is void. */
  epoch: number;
  /**
   * Opens the host's creation preview for a title and resolves with the doc once the writer
   * confirmed and it exists, or `null` when they cancelled. Without it, creation is not offered.
   */
  requestCreation?(title: string): Promise<DocumentCreateResult | null>;
  /** The link to a doc this menu created is in the text: tell the writer and offer Open. */
  created?(result: DocumentCreateResult): void;
  notify(message: string, kind: "info" | "error"): void;
};

export type ReferenceMenuLabels = {
  documents: string;
  /** Accessible names of the `@` and `[[` lists. */
  mentionList: string;
  wikiList: string;
  loading: string;
  create(title: string): string;
  createHint: string;
  untitled: string;
  /** Notices. */
  cannotLink: string;
  unavailable: string;
  textMoved: string;
  creationFailed: string;
};

export const DEFAULT_REFERENCE_LABELS: ReferenceMenuLabels = {
  documents: "Documents",
  mentionList: "Mention a document",
  wikiList: "Link to a document",
  loading: "Your docs are still loading…",
  create: (title) => `Create “${title}”`,
  createHint: "Choose where it lives before anything is created",
  untitled: "Untitled",
  cannotLink: "You cannot add links here right now.",
  unavailable: "That doc is no longer available to you.",
  textMoved: "The text changed, so the link was not added.",
  creationFailed: "Could not create the doc. Nothing was linked.",
};

export type ReferenceMenuOptions = {
  getHost(): ReferenceHost;
  labels?: Partial<ReferenceMenuLabels>;
};

export type ReferenceMenu = {
  /** The `mention` and `wiki` triggers. */
  triggers: TriggerDefinition[];
  /** The `@` provider (documents only: compose people on it) and the `[[` provider. */
  documents: { mention: SuggestionProvider; wiki: SuggestionProvider };
  commandActions: EditorCommandActions;
};

type Row =
  | { kind: "doc"; entry: DocumentLinkEntry; alias?: string }
  | { kind: "create"; title: string }
  | { kind: "loading" };

const MAX_ALIAS = 200;

/** `Runbook|the runbook` → the search text and the alias the writer typed after the bar. */
export function splitAlias(query: string): { search: string; alias?: string } {
  const bar = query.indexOf("|");
  if (bar === -1) return { search: query };
  const alias = query
    .slice(bar + 1)
    .replace(/\s+/g, " ")
    .trim();
  return {
    search: query.slice(0, bar),
    ...(alias === "" || alias.length > MAX_ALIAS || alias.includes("|") ? {} : { alias }),
  };
}

const wikiLinkType = (editor: Editor) => editor.schema.nodes.wikiLink;

const KEY_LINK = /^DOC-\d+$/;

/** Replaces `range` with a link to `key` (and the writer's alias), as one undo step. */
function placeLink(
  editor: Editor,
  range: DocRange,
  link: { key: string; alias?: string },
): boolean {
  const type = wikiLinkType(editor);
  if (type === undefined || !editor.isEditable) return false;
  const size = editor.state.doc.content.size;
  if (range.from < 0 || range.to > size || range.from >= range.to) return false;
  try {
    const node = type.create({ key: link.key, kind: null, label: link.alias ?? null });
    const tr = editor.state.tr.replaceWith(range.from, range.to, node);
    // The caret goes after the link, so the writer keeps typing without reopening the menu.
    tr.setSelection(TextSelection.near(tr.doc.resolve(range.from + node.nodeSize), 1));
    closeHistory(tr);
    editor.view.dispatch(tr.scrollIntoView());
    return true;
  } catch {
    return false;
  }
}

export function createReferenceMenu(options: ReferenceMenuOptions): ReferenceMenu {
  const labels = { ...DEFAULT_REFERENCE_LABELS, ...options.labels };
  // One creation at a time per editor: a second `Create` while a preview is open is ignored.
  let creating = false;

  function recover(result: DocumentCreateResult, reason: string, port: DocumentLinksPort): void {
    const host = options.getHost();
    (host.port ?? port).recoverCreated(result, reason);
  }

  /** Why the link cannot be placed right now, or `null` when it can. */
  function blocker(
    editor: Editor,
    source: { port: DocumentLinksPort; epoch: number },
  ): string | null {
    const host = options.getHost();
    if (editor.isDestroyed || !editor.isEditable) return "the doc can no longer be edited";
    if (host.epoch !== source.epoch) return "the doc was reloaded";
    if (host.port === undefined || host.port.sourceDocId !== source.port.sourceDocId) {
      return "another doc is open";
    }
    if (!host.port.canInsert()) return "you can no longer edit this doc";
    return null;
  }

  /**
   * Preview, create, then place the link where the writer asked for it. `dropTypedOnCancel`
   * removes the typed `/new` text when the writer closes the preview (a command, not content).
   */
  async function createAndLink(
    editor: Editor,
    range: DocRange,
    title: string,
    when: { dropTypedOnCancel: boolean },
  ): Promise<void> {
    const host = options.getHost();
    const port = host.port;
    if (port === undefined || host.requestCreation === undefined || !port.canInsert()) {
      host.notify(labels.cannotLink, "info");
      return;
    }
    if (creating) return;
    const typed = rangeText(editor, range);
    const tracked = trackRange(editor, range);
    const source = { port, epoch: host.epoch };
    creating = true;
    try {
      let result: DocumentCreateResult | null;
      try {
        result = await host.requestCreation(title);
      } catch {
        options.getHost().notify(labels.creationFailed, "error");
        return;
      }
      if (result === null) {
        const anchor = textAnchor(editor, tracked, typed);
        if (when.dropTypedOnCancel && anchor !== null && !editor.isDestroyed && editor.isEditable) {
          editor.view.dispatch(editor.state.tr.delete(anchor.from, anchor.to));
        }
        return;
      }
      const reason = blocker(editor, source);
      const anchor = reason === null ? textAnchor(editor, tracked, typed) : null;
      if (reason !== null || anchor === null || !placeLink(editor, anchor, { key: result.key })) {
        recover(result, reason ?? "the text it was meant for changed", port);
        return;
      }
      editor.commands.focus();
      options.getHost().created?.(result);
    } finally {
      tracked.release();
      creating = false;
    }
  }

  function commitDoc(editor: Editor, range: DocRange, entry: DocumentLinkEntry, alias?: string) {
    const host = options.getHost();
    const port = host.port;
    if (port === undefined || !port.canInsert() || !editor.isEditable) {
      host.notify(labels.cannotLink, "info");
      return;
    }
    // The row may be older than a revoke or a move: only a doc the viewer reads now is linked.
    if (port.describe(entry.key).state !== "available") {
      host.notify(labels.unavailable, "info");
      return;
    }
    if (!placeLink(editor, range, { key: entry.key, ...(alias === undefined ? {} : { alias }) })) {
      host.notify(labels.textMoved, "info");
    }
  }

  function provider(trigger: "mention" | "wiki"): SuggestionProvider {
    return defineSuggestionProvider<Row>({
      triggers: [trigger],
      label: trigger === "wiki" ? labels.wikiList : labels.mentionList,
      groupLabels: { documents: labels.documents },
      getItems: (query, { editor }) => {
        const host = options.getHost();
        const port = host.port;
        if (port === undefined || !editor.isEditable) return [];
        if (!port.ready()) return [{ kind: "loading" }];
        const { search, alias } = trigger === "wiki" ? splitAlias(query) : { search: query };
        const rows: Row[] = port
          .search(search)
          .map((entry) => ({ kind: "doc", entry, ...(alias === undefined ? {} : { alias }) }));
        const title = cleanNewDocTitle(search);
        if (
          title !== "" &&
          host.requestCreation !== undefined &&
          isCreatableTitle(title) &&
          port.planCreation(title) !== null
        ) {
          rows.push({ kind: "create", title });
        }
        return rows;
      },
      toOption: (row) => {
        if (row.kind === "loading") {
          return {
            id: "loading",
            label: labels.loading,
            disabled: true,
            group: "documents",
            icon: createElement(Loader, { size: 16 }),
          };
        }
        if (row.kind === "create") {
          return {
            id: "create",
            label: labels.create(row.title),
            description: labels.createHint,
            group: "documents",
            icon: createElement(FilePlus, { size: 16 }),
          };
        }
        const { entry } = row;
        return {
          id: `doc:${entry.id}`,
          label: entry.title === "" ? labels.untitled : entry.title,
          description: [entry.scopeLabel, entry.folderLabel].filter(Boolean).join(" · "),
          meta: entry.key,
          group: "documents",
          icon: createElement(FileText, { size: 16 }),
        };
      },
      onSelect: (row, { editor, range }) => {
        if (row.kind === "doc") commitDoc(editor, range, row.entry, row.alias);
        else if (row.kind === "create") {
          void createAndLink(editor, range, row.title, { dropTypedOnCancel: false });
        }
      },
    });
  }

  const defaults = defaultTriggers().filter(
    (trigger) => trigger.id === "mention" || trigger.id === "wiki",
  );

  return {
    triggers: defaults,
    documents: { mention: provider("mention"), wiki: provider("wiki") },
    commandActions: {
      // `/link` reopens the document picker at `[[`, where only documents are listed.
      "link-document": ({ editor, range }) => {
        editor.chain().focus().insertContentAt(range, "[[").run();
      },
      "new-document": ({ editor, range }) => {
        // The `/` query filters the command list, so it cannot carry a title: the preview asks.
        void createAndLink(editor, range, "", { dropTypedOnCancel: true });
      },
    },
  };
}

/** Whether a stored key is a document key this menu can describe and open (not an issue key). */
export const isDocumentKey = (key: string): boolean => KEY_LINK.test(key);
