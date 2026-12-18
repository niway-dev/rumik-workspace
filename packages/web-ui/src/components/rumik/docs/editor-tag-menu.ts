/**
 * The `#` menu of the Docs editor (AC7), plugged into the existing `editorMenus` contract:
 *
 *   const tags = createTagMenu({ getSources });
 *   editorMenus={{
 *     triggers: [...others, ...tags.triggers],     // the `tag` trigger; `/tag` reopens it
 *     providers: [...others, ...tags.providers],
 *   }}
 *
 * `getSources` is read on every keystroke, so it must be cheap and must return only what the viewer
 * may read right now (the replica's rows, not a cache of an earlier session). Selecting a tag
 * replaces the typed `#query` with `#tag` as ordinary text: nothing is stored, no manual tag is
 * written, and one undo restores what was typed.
 */
import type { Editor } from "@tiptap/react";
import { Hash } from "lucide-react";
import { createElement } from "react";
import {
  buildTagCatalog,
  suggestTags,
  type TagScanOptions,
  type TagSources,
  type TagSuggestion,
} from "./doc-tags";
import { readInlineTags } from "./editor-tag-decorations";
import { defaultTriggers, type TriggerDefinition } from "./editor-triggers";
import { defineSuggestionProvider, type SuggestionProvider } from "./editor-suggestions";
import type { DocRange } from "./editor-commands";

export type TagMenuLabels = {
  /** Accessible name of the list. */
  list: string;
  existingGroup: string;
  newGroup: string;
  /** Row text for a value no visible document uses yet. */
  newTag(tag: string): string;
  /** Secondary text of an existing tag. */
  usedBy(count: number): string;
  property: string;
  inText: string;
  both: string;
};

export const DEFAULT_TAG_MENU_LABELS: TagMenuLabels = {
  list: "Tags",
  existingGroup: "Tags",
  newGroup: "New tag",
  newTag: (tag) => `New tag “${tag}”`,
  usedBy: (count) => (count === 1 ? "1 document" : `${count} documents`),
  property: "Property",
  inText: "In text",
  both: "Property and text",
};

export type TagMenuOptions = TagScanOptions & {
  /**
   * What the menu may suggest, read per query. Rows the viewer cannot read, archived rows and
   * anything cached from another scope must not be in it; `canRead` is a second gate.
   */
  getSources(): TagSources;
  labels?: Partial<TagMenuLabels>;
  /** Most existing tags to offer. Default 8. */
  limit?: number;
};

function originLabel(entry: { manual: boolean; inline: boolean }, labels: TagMenuLabels) {
  return entry.manual && entry.inline
    ? labels.both
    : entry.manual
      ? labels.property
      : labels.inText;
}

/**
 * Replaces the trigger range with `#tag` and one trailing space, in one transaction that starts its
 * own undo step. The text is checked first: if the range no longer holds the typed `#query` (the
 * document moved on), nothing is written. Returns whether it wrote.
 */
export function commitTag(editor: Editor, range: DocRange, tag: string): boolean {
  const { state } = editor;
  if (!editor.isEditable || range.from < 0 || range.to > state.doc.content.size) return false;
  if (range.from >= range.to) return false;
  if (!state.doc.textBetween(range.from, range.to, "\n", "￼").startsWith("#")) return false;
  const $to = state.doc.resolve(range.to);
  const end = Math.min($to.parent.content.size, $to.parentOffset + 1);
  const next = $to.parent.textBetween($to.parentOffset, end, "\n", "￼");
  const spaceFollows = next !== "" && /\s/u.test(next);
  const inserted = spaceFollows ? `#${tag}` : `#${tag} `;
  // Past the tag (and past an existing space), so the caret does not sit against it and reopen
  // the menu. One chain is one transaction, and it starts its own undo step: one undo gives back
  // the typed `#query`, not the text before it. `closeHistory$` is the key prosemirror-history
  // reads (`closeHistory(tr)`); a test pins it to the installed version.
  return editor
    .chain()
    .command(({ tr }) => {
      tr.setMeta("closeHistory$", true);
      return true;
    })
    .insertContentAt(range, { type: "text", text: inserted })
    .setTextSelection(range.from + inserted.length + (spaceFollows ? 1 : 0))
    .scrollIntoView()
    .run();
}

/** The `#` provider: visible tags, deduplicated case-insensitively, then one explicit new value. */
export function createTagProvider(options: TagMenuOptions): SuggestionProvider {
  const labels = { ...DEFAULT_TAG_MENU_LABELS, ...options.labels };
  return defineSuggestionProvider<TagSuggestion>({
    triggers: ["tag"],
    label: labels.list,
    groupLabels: { existing: labels.existingGroup, new: labels.newGroup },
    getItems: (query, { editor }) => {
      if (!editor.isEditable) return [];
      const sources = options.getSources();
      // The open doc is read from its live text, so a tag typed a moment ago is already known.
      const current = sources.current
        ? {
            docId: sources.current.docId,
            inlineTags: readInlineTags(editor, {
              ...options,
              // What the writer is typing right now is the query, not a tag of the document.
              excludeAt: editor.state.selection.from,
            }).map((entry) => entry.tag),
          }
        : undefined;
      return suggestTags(buildTagCatalog({ ...sources, current }), query, {
        limit: options.limit,
        allowNumericTags: options.allowNumericTags,
      });
    },
    toOption: (item) =>
      item.kind === "existing"
        ? {
            id: `tag:${item.entry.key}`,
            label: `#${item.entry.tag}`,
            description: labels.usedBy(item.entry.docCount),
            meta: originLabel(item.entry, labels),
            group: "existing",
            icon: createElement(Hash, { size: 16 }),
          }
        : {
            id: `new:${item.tag}`,
            label: labels.newTag(item.tag),
            group: "new",
            icon: createElement(Hash, { size: 16 }),
          },
    onSelect: (item, { editor, range }) => {
      commitTag(editor, range, item.kind === "existing" ? item.entry.tag : item.tag);
    },
  });
}

/** What to spread into `editorMenus`: the `tag` trigger and its provider. */
export function createTagMenu(options: TagMenuOptions): {
  triggers: TriggerDefinition[];
  providers: SuggestionProvider[];
} {
  return {
    triggers: defaultTriggers({ allowNumericTags: options.allowNumericTags }).filter(
      (trigger) => trigger.id === "tag",
    ),
    providers: [createTagProvider(options)],
  };
}
