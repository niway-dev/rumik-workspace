import { useState } from "react";
import type { DocsSort } from "@rumik/domain/docs";

/** How the Docs explorer draws its trees: a preference of this device (`localStorage`). */
export type DocsTreePreferences = {
  /** Folders whose only child is a folder shown as one `a/b` row. */
  compact: boolean;
  setCompact(value: boolean): void;
  /** The order of the docs inside each folder. */
  sort: DocsSort;
  setSort(value: DocsSort): void;
};

const COMPACT_KEY = "rumik.docs.compact";
const SORT_KEY = "rumik.docs.sort";

function read(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Storage is full or blocked: the choice still applies until the page closes.
  }
}

export function useDocsTreePreferences(): DocsTreePreferences {
  const [compact, setCompact] = useState(() => read(COMPACT_KEY) === "1");
  const [sort, setSort] = useState<DocsSort>(() =>
    read(SORT_KEY) === "updated" ? "updated" : "name",
  );
  return {
    compact,
    setCompact(value) {
      setCompact(value);
      write(COMPACT_KEY, value ? "1" : "0");
    },
    sort,
    setSort(value) {
      setSort(value);
      write(SORT_KEY, value);
    },
  };
}
