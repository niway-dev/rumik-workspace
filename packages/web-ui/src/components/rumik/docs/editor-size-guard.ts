/**
 * Document size growth guard for the Docs editor: warns from 90% (measured off the typing path,
 * 500 ms after the last change) and refuses local transactions that would grow the document past
 * the 512 KiB stored JSON cap. Remote collaboration steps, snapshot adoption (`addToHistory: false`)
 * and undo are never refused, and deleting or shrinking always works, including above 100%.
 */
import { BODY_LIMIT_BYTES, BODY_WARN_RATIO, bodyBytesOf, type BodySize } from "@rumik/domain/docs";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { RemoveMarkStep, ReplaceStep } from "@tiptap/pm/transform";
import { Extension } from "@tiptap/react";

/** Off-path measurement delay after the last edit so typing never serializes the full document. */
export const SIZE_MEASURE_DEBOUNCE_MS = 500;
/** Single transactions inserting more than this trigger an exact check even below 90%. */
export const LARGE_INSERT_BYTES = 16 * 1024;

/** `prosemirror-collab` tags every received/rebased transaction with this key (`new PluginKey("collab")`). */
const COLLAB_META = "collab$";
/** `prosemirror-history` tags undo (`redo: false`) and redo (`redo: true`) with this key. */
const HISTORY_META = "history$";

const utf8 = new TextEncoder();

export type DocSizeGuardOptions = {
  /** Maximum stored UTF-8 JSON bytes (defaults to `BODY_LIMIT_BYTES`, 512 KiB). */
  limitBytes?: number;
  /** Fraction of `limitBytes` at which the warning begins (defaults to `BODY_WARN_RATIO`, 0.9). */
  warnRatio?: number;
  /** Debounce delay in ms for off-path measurement (defaults to 500 ms). */
  measureDebounceMs?: number;
  /** Minimum single-transaction insertion bytes checked even below `warnRatio` (defaults to 16 KiB). */
  largeInsertBytes?: number;
  /** Called with the latest measured size (on load/snapshot adoption, on exact checks, or 500 ms after edits). */
  onSizeChange?: (size: BodySize) => void;
  /** Called when a local transaction is refused because it would grow the document past `limitBytes`. */
  onGrowthRefused?: () => void;
  /** Called when a local document-changing transaction is accepted (lets the UI clear a prior refusal). */
  onAcceptedChange?: () => void;
};

type TxGrowth = {
  pureDeletion: boolean;
  insertUpperBound: number;
  needsExact: boolean;
};

function isUndoTransaction(tr: Transaction): boolean {
  const history = tr.getMeta(HISTORY_META) as { redo?: boolean } | undefined;
  return history !== undefined && history.redo !== true;
}

function isCollabTransaction(tr: Transaction): boolean {
  return tr.getMeta(COLLAB_META) !== undefined;
}

function isSnapshotOrLoadTransaction(tr: Transaction): boolean {
  return tr.getMeta("addToHistory") === false;
}

function isBypassedTransaction(tr: Transaction): boolean {
  return isCollabTransaction(tr) || isSnapshotOrLoadTransaction(tr) || isUndoTransaction(tr);
}

/**
 * Conservative upper bound on how many UTF-8 JSON bytes `tr` can add, computed from `tr.steps`
 * alone (never serializes the full document). For ordinary single-character typing this does zero
 * string or buffer allocations.
 */
function inspectTransactionGrowth(tr: Transaction): TxGrowth {
  let pureDeletion = true;
  let insertUpperBound = 0;
  let needsExact = false;

  for (const step of tr.steps) {
    if (step instanceof ReplaceStep) {
      if (step.slice.size === 0) continue;
      pureDeletion = false;
      const { slice } = step;
      const first =
        slice.openStart === 0 && slice.openEnd === 0 && slice.content.childCount === 1
          ? slice.content.firstChild
          : null;
      if (first !== null && first.isText) {
        const text = first.text ?? "";
        if (first.marks.length === 0 && text.length <= 256) {
          // A UTF-16 code unit encodes to at most 6 ASCII bytes in JSON (`\uXXXX`), plus wrapper overhead.
          insertUpperBound += text.length * 6 + 64;
        } else if (first.marks.length === 0) {
          insertUpperBound += utf8.encode(JSON.stringify(text)).byteLength + 64;
        } else {
          insertUpperBound += utf8.encode(JSON.stringify(step.toJSON())).byteLength + 128;
        }
      } else {
        insertUpperBound += utf8.encode(JSON.stringify(step.toJSON())).byteLength + 256;
      }
    } else if (step instanceof RemoveMarkStep) {
      continue;
    } else {
      pureDeletion = false;
      needsExact = true;
      insertUpperBound += utf8.encode(JSON.stringify(step.toJSON())).byteLength + 512;
    }
  }

  return { pureDeletion, insertUpperBound, needsExact };
}

type SizeCache = {
  doc: ProseMirrorNode | null;
  exactBytes: number | null;
  upperBoundBytes: number;
};

export const docSizeGuardKey = new PluginKey<number>("rumikDocSizeGuard");

/**
 * Standalone ProseMirror plugin implementing the document size guard. Exported directly so unit
 * tests and headless benchmarks can attach it to an `EditorState` without mounting Tiptap.
 */
export function createDocSizeGuardPlugin(options: DocSizeGuardOptions = {}): Plugin<number> {
  const limitBytes = options.limitBytes ?? BODY_LIMIT_BYTES;
  const warnRatio = options.warnRatio ?? BODY_WARN_RATIO;
  const measureDebounceMs = options.measureDebounceMs ?? SIZE_MEASURE_DEBOUNCE_MS;
  // Cap the large-insert threshold at half the headroom above `warnRatio` so small test limits
  // preserve the same guarantee that an unchecked edit below `warnRatio` cannot cross `limitBytes`.
  const headroom = Math.max(1, Math.floor((limitBytes * (1 - warnRatio)) / 2));
  const largeInsertBytes = Math.min(options.largeInsertBytes ?? LARGE_INSERT_BYTES, headroom);
  const warnBytes = limitBytes * warnRatio;

  const cache: SizeCache = { doc: null, exactBytes: null, upperBoundBytes: 0 };
  const exactByTx = new WeakMap<Transaction, number>();
  const growthByTx = new WeakMap<Transaction, number>();
  const localAcceptedTx = new WeakSet<Transaction>();

  const toSize = (bytes: number): BodySize => ({
    bodyBytes: bytes,
    nearLimit: bytes >= warnBytes,
    overLimit: bytes > limitBytes,
  });

  return new Plugin<number>({
    key: docSizeGuardKey,
    state: {
      init(_config, instance) {
        const bytes = bodyBytesOf(instance.doc.toJSON());
        cache.doc = instance.doc;
        cache.exactBytes = bytes;
        cache.upperBoundBytes = bytes;
        return 0;
      },
      apply(tr, value, _oldState, newState) {
        if (!tr.docChanged) return value;
        const measured = exactByTx.get(tr);
        if (measured !== undefined) {
          cache.doc = newState.doc;
          cache.exactBytes = measured;
          cache.upperBoundBytes = measured;
          return value + 1;
        }
        if (isSnapshotOrLoadTransaction(tr) && !isCollabTransaction(tr)) {
          // One-time load or snapshot adoption: measure immediately so warnings/alerts appear right away.
          const bytes = bodyBytesOf(newState.doc.toJSON());
          cache.doc = newState.doc;
          cache.exactBytes = bytes;
          cache.upperBoundBytes = bytes;
          return value + 1;
        }
        if (isBypassedTransaction(tr)) {
          // Remote step or undo: mark exact size stale so the next local edit cannot trust an old
          // bound, and let the debounced view timer refresh the UI off the typing path.
          cache.doc = newState.doc;
          cache.exactBytes = null;
          return value + 1;
        }
        const growth = growthByTx.get(tr) ?? inspectTransactionGrowth(tr).insertUpperBound;
        const prevUpper = cache.doc === tr.before ? cache.upperBoundBytes : limitBytes;
        cache.doc = newState.doc;
        cache.upperBoundBytes = prevUpper + growth;
        return value + 1;
      },
    },
    filterTransaction(tr, state) {
      if (!tr.docChanged) return true;
      if (isBypassedTransaction(tr)) return true;

      const check = inspectTransactionGrowth(tr);
      growthByTx.set(tr, check.insertUpperBound);
      if (check.pureDeletion) {
        localAcceptedTx.add(tr);
        return true;
      }

      const cacheFresh = cache.doc === state.doc;
      const hasExact = cacheFresh && cache.exactBytes !== null;
      const upperBound = cacheFresh ? cache.upperBoundBytes : limitBytes;
      const isNearOrOver = !hasExact || upperBound >= warnBytes;
      const isLargeInsert = check.insertUpperBound > largeInsertBytes;

      if (!isNearOrOver && !isLargeInsert) {
        localAcceptedTx.add(tr);
        return true;
      }

      // Even from 90% up, skip full serialization when the conservative upper bound still stays
      // strictly within the cap (keeps typing fast on 480 KB documents).
      if (
        !isLargeInsert &&
        !check.needsExact &&
        hasExact &&
        upperBound + check.insertUpperBound <= limitBytes
      ) {
        localAcceptedTx.add(tr);
        return true;
      }

      const nextBytes = bodyBytesOf(tr.doc.toJSON());
      if (nextBytes <= limitBytes) {
        exactByTx.set(tr, nextBytes);
        localAcceptedTx.add(tr);
        return true;
      }

      const prevBytes =
        hasExact && cache.exactBytes === cache.upperBoundBytes
          ? cache.exactBytes
          : bodyBytesOf(state.doc.toJSON());
      if (nextBytes > prevBytes) {
        options.onGrowthRefused?.();
        return false;
      }

      // Shrinking or equal byte size while over 100% is always allowed.
      exactByTx.set(tr, nextBytes);
      localAcceptedTx.add(tr);
      return true;
    },
    view(editorView) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let lastReportedBytes: number | null = null;

      const clearTimer = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      };

      const report = (bytes: number) => {
        if (bytes === lastReportedBytes) return;
        lastReportedBytes = bytes;
        options.onSizeChange?.(toSize(bytes));
      };

      const scheduleMeasure = () => {
        clearTimer();
        timer = setTimeout(() => {
          timer = null;
          if (editorView.isDestroyed) return;
          const bytes = bodyBytesOf(editorView.state.doc.toJSON());
          cache.doc = editorView.state.doc;
          cache.exactBytes = bytes;
          cache.upperBoundBytes = bytes;
          report(bytes);
        }, measureDebounceMs);
      };

      // Report initial document size once on mount.
      if (cache.doc === editorView.state.doc && cache.exactBytes !== null) {
        report(cache.exactBytes);
      }

      return {
        update(view, prevState) {
          if (view.state.doc === prevState.doc) return;
          // Clear a prior refusal after any accepted local edit (e.g. deleting or shrinking).
          // We check `lastTx` indirectly: if `cache.exactBytes !== null` and exact equals upperBound
          // on a local edit, or if a local edit moved the doc, notify acceptance.
          if (
            cache.doc === view.state.doc &&
            cache.exactBytes !== null &&
            cache.exactBytes === cache.upperBoundBytes
          ) {
            clearTimer();
            report(cache.exactBytes);
          } else {
            scheduleMeasure();
          }
        },
        destroy() {
          clearTimer();
        },
      };
    },
    appendTransaction(transactions) {
      if (
        options.onAcceptedChange !== undefined &&
        transactions.some((tr) => localAcceptedTx.has(tr))
      ) {
        options.onAcceptedChange();
      }
      return null;
    },
  });
}

/** Tiptap extension wrapper around {@link createDocSizeGuardPlugin}. */
export const DocSizeGuard = Extension.create<DocSizeGuardOptions>({
  name: "docSizeGuard",
  // Run ahead of normal input plugins so refused transactions stop before side effects.
  priority: 900,
  addOptions() {
    return {};
  },
  addProseMirrorPlugins() {
    return [createDocSizeGuardPlugin(this.options)];
  },
});
