import {
  ALLOW_OVERSIZED_DOC_META,
  BODY_LIMIT_BYTES,
  BODY_WARN_RATIO,
  bodyBytesOf,
  type BodySize,
} from "@rumik/domain/docs";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import { Extension } from "@tiptap/react";

export const SIZE_MEASURE_DEBOUNCE_MS = 500;
export const LARGE_INSERT_BYTES = 16 * 1024;

/** `prosemirror-collab` tags every received/rebased transaction with `new PluginKey("collab")`. */
const COLLAB_META = "collab$";
/** `prosemirror-history` tags undo (`redo: false`) and redo (`redo: true`) with this key. */
const HISTORY_META = "history$";

const utf8 = new TextEncoder();

export type DocSizeGuardOptions = {
  limitBytes?: number;
  warnRatio?: number;
  measureDebounceMs?: number;
  largeInsertBytes?: number;
  onSizeChange?: (size: BodySize) => void;
  onGrowthRefused?: () => void;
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

function isAllowOversizedTransaction(tr: Transaction): boolean {
  return tr.getMeta(ALLOW_OVERSIZED_DOC_META) === true;
}

function isBypassedTransaction(tr: Transaction): boolean {
  return (
    isCollabTransaction(tr) ||
    isSnapshotOrLoadTransaction(tr) ||
    isAllowOversizedTransaction(tr) ||
    isUndoTransaction(tr)
  );
}

/**
 * Conservative upper bound on UTF-8 JSON bytes `tr` can add for `ReplaceStep` transactions,
 * computed from `tr.steps` alone without serializing the full document. Non-`ReplaceStep` edits
 * (including `AddMarkStep` and `RemoveMarkStep`, which can duplicate marks across many runs or
 * split one text node into three) set `needsExact` so the guard always measures `tr.doc` directly.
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
    } else {
      pureDeletion = false;
      needsExact = true;
    }
  }

  return { pureDeletion, insertUpperBound, needsExact };
}

type SizeCache = {
  doc: ProseMirrorNode | null;
  /** Exact UTF-8 JSON bytes of `doc`, or `null` whenever `doc` has unmeasured changes. */
  exactBytes: number | null;
  /** Conservative upper bound on `doc`'s bytes, or `null` after remote/undo changes. */
  upperBoundBytes: number | null;
};

export const docSizeGuardKey = new PluginKey<number>("rumikDocSizeGuard");

export function createDocSizeGuardPlugin(options: DocSizeGuardOptions = {}): Plugin<number> {
  const limitBytes = options.limitBytes ?? BODY_LIMIT_BYTES;
  const warnRatio = options.warnRatio ?? BODY_WARN_RATIO;
  const measureDebounceMs = options.measureDebounceMs ?? SIZE_MEASURE_DEBOUNCE_MS;
  // Cap the large-insert threshold at half the headroom above `warnRatio` so small test limits
  // preserve the same guarantee that an unchecked edit below `warnRatio` cannot cross `limitBytes`.
  const headroom = Math.max(1, Math.floor((limitBytes * (1 - warnRatio)) / 2));
  const largeInsertBytes = Math.min(options.largeInsertBytes ?? LARGE_INSERT_BYTES, headroom);
  const warnBytes = limitBytes * warnRatio;

  const cache: SizeCache = { doc: null, exactBytes: null, upperBoundBytes: null };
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
        if (
          (isSnapshotOrLoadTransaction(tr) && !isCollabTransaction(tr)) ||
          isAllowOversizedTransaction(tr)
        ) {
          const bytes = bodyBytesOf(newState.doc.toJSON());
          cache.doc = newState.doc;
          cache.exactBytes = bytes;
          cache.upperBoundBytes = bytes;
          return value + 1;
        }
        if (isBypassedTransaction(tr)) {
          // Remote step or undo: mark both exact size and bound unknown so the next local edit
          // cannot trust an old bound, and the debounced timer refreshes the UI off the typing path.
          cache.doc = newState.doc;
          cache.exactBytes = null;
          cache.upperBoundBytes = null;
          return value + 1;
        }
        const growth = growthByTx.get(tr) ?? inspectTransactionGrowth(tr).insertUpperBound;
        const prevUpper = cache.doc === tr.before ? cache.upperBoundBytes : null;
        cache.doc = newState.doc;
        cache.exactBytes = null;
        cache.upperBoundBytes = prevUpper === null ? null : prevUpper + growth;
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
      const upperBound = cacheFresh ? cache.upperBoundBytes : null;
      const isNearOrOver = upperBound === null || upperBound >= warnBytes;
      const isLargeInsert = check.insertUpperBound > largeInsertBytes;

      if (!isNearOrOver && !isLargeInsert && !check.needsExact) {
        localAcceptedTx.add(tr);
        return true;
      }

      // Even from 90% up, skip full serialization when the conservative upper bound still stays
      // strictly within the cap (keeps typing fast on 480 KB documents).
      if (
        !isLargeInsert &&
        !check.needsExact &&
        upperBound !== null &&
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
        cacheFresh && cache.exactBytes !== null
          ? cache.exactBytes
          : bodyBytesOf(state.doc.toJSON());
      if (nextBytes > prevBytes) {
        options.onGrowthRefused?.();
        return false;
      }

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

      if (cache.doc === editorView.state.doc && cache.exactBytes !== null) {
        report(cache.exactBytes);
      }

      return {
        update(view, prevState) {
          if (view.state.doc === prevState.doc) return;
          if (cache.doc === view.state.doc && cache.exactBytes !== null) {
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

export const DocSizeGuard = Extension.create<DocSizeGuardOptions>({
  name: "docSizeGuard",
  priority: 900,
  addOptions() {
    return {};
  },
  addProseMirrorPlugins() {
    return [createDocSizeGuardPlugin(this.options)];
  },
});
