/**
 * The label objects of the editor's parts, built from the shared editor words. The Tiptap
 * extensions and menus take plain label objects, so the words of a language are turned into them
 * here; each part's English default is the same function over `EDITOR_COPY`.
 */
import { EDITOR_COPY } from "../../../lib/copy/editor";
import type { Localized } from "../../../lib/copy/messages";
import type { BlockControlsLabels } from "./block-controls-model";
import type { CodeBlockLabels } from "./editor-code-block";
import type { EditorCommandId, EditorCommandLabels } from "./editor-commands";
import type { PickerMessages } from "./editor-picker";
import type { ReferenceMenuLabels } from "./editor-reference-menu";
import type { TagMenuLabels } from "./editor-tag-menu";
import type { UrlLinkMessages } from "./editor-url-link";
import type { TableControlsLabels } from "./table-controls";

export type EditorCopy = Localized<typeof EDITOR_COPY>;

const lookup = (words: object, key: string) => (words as Record<string, string | undefined>)[key];

/** The `/` menu's words, with the host's own words laid over them. */
export function commandLabelsFrom(
  copy: EditorCopy,
  host: EditorCommandLabels = {},
): EditorCommandLabels {
  const labels: EditorCommandLabels = {};
  for (const [id, words] of Object.entries(copy.commands)) {
    const key = id as EditorCommandId;
    labels[key] = { label: words.label, description: words.description, ...host[key] };
  }
  return labels;
}

export function blockControlsLabelsFrom(copy: EditorCopy = EDITOR_COPY): BlockControlsLabels {
  const words = copy.blockControls;
  const refusal = (reason: string) => lookup(copy.refusals, reason);
  return {
    add: words.add,
    handle: words.handle,
    menu: words.menu,
    moveUp: words.moveUp,
    moveDown: words.moveDown,
    duplicate: words.duplicate,
    delete: words.delete,
    dropLine: words.dropLine,
    turnInto: words.turnInto,
    back: words.back,
    insertRow: words.insertRow,
    insertColumn: words.insertColumn,
    deleteRow: words.deleteRow,
    deleteColumn: words.deleteColumn,
    turned: (block, type) => words.turned({ block, type }),
    notConvertible: (reason) => lookup(copy.conversionRefusals, reason) ?? words.cannotConvert,
    rowInserted: words.rowInserted,
    columnInserted: words.columnInserted,
    rowDeleted: words.rowDeleted,
    columnDeleted: words.columnDeleted,
    tableRefused: (reason) => lookup(copy.tableRefusals, reason) ?? words.tableUnchanged,
    headingMovesAlone: words.headingMovesAlone,
    moved: (block, position, total) => words.moved({ block, position, total }),
    duplicated: (block, position, total) => words.duplicated({ block, position, total }),
    deleted: (block) => words.deleted({ block }),
    added: () => words.added,
    dragStarted: (block) => words.dragStarted({ block }),
    dragOver: (block, position, total) => words.dragOver({ block, position, total }),
    dragCancelled: (block) => words.dragCancelled({ block }),
    refused: (reason) => refusal(reason) ?? words.notMoved,
    unavailable: (reason) => refusal(reason) ?? words.moveUnavailable,
    undoRefused: (kind) => (kind === "redo" ? words.redoRefused : words.undoRefused),
    blockNames: { ...copy.blockNames },
  };
}

export function tableControlsLabelsFrom(copy: EditorCopy = EDITOR_COPY): TableControlsLabels {
  const words = copy.table;
  return {
    addRow: words.addRow,
    addColumn: words.addColumn,
    preview: (axis, delta) =>
      (axis === "row" ? words.previewRows : words.previewColumns)({
        sign: delta > 0 ? "+" : "−",
        count: Math.abs(delta),
      }),
    added: (axis, count) => (axis === "row" ? words.addedRows : words.addedColumns)({ count }),
    removed: (axis, count) =>
      (axis === "row" ? words.removedRows : words.removedColumns)({ count }),
    refused: words.refused,
  };
}

export const codeBlockLabelsFrom = (copy: EditorCopy = EDITOR_COPY): CodeBlockLabels => ({
  ...copy.codeBlock,
});

export function referenceLabelsFrom(copy: EditorCopy = EDITOR_COPY): ReferenceMenuLabels {
  return { ...copy.reference, create: (title) => copy.reference.create({ title }) };
}

export function tagMenuLabelsFrom(copy: EditorCopy = EDITOR_COPY): TagMenuLabels {
  return {
    ...copy.tagMenu,
    newTag: (tag) => copy.tagMenu.newTag({ tag }),
    usedBy: (count) => copy.tagMenu.usedBy({ count }),
  };
}

export function pickerMessagesFrom(copy: EditorCopy = EDITOR_COPY): PickerMessages {
  const { loading, empty, error, results } = copy.menu;
  return { loading, empty, error, results: (count) => results({ count }) };
}

export const urlLinkMessagesFrom = (copy: EditorCopy = EDITOR_COPY): UrlLinkMessages => ({
  ...copy.urlLink,
});
