import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { isPlainEscape } from "@rumik/web-ui";
import type { LocalRow } from "@rumik/domain/repositories";
import { useReplicaRows, useSyncEngine } from "@rumik/sync-react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

/** How long typing pauses before the replica is searched. */
export const SEARCH_DEBOUNCE_MS = 150;

const styles = stylex.create({
  field: {
    backgroundColor: { ":focus": v5.surf, default: v5.chip },
    borderColor: { ":focus": v5.line2, default: v5.line },
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "13px",
    height: "28px",
    outlineColor: { ":focus-visible": v5Accent.acc, default: "transparent" },
    outlineOffset: "1px",
    outlineStyle: { ":focus-visible": "solid", default: "none" },
    outlineWidth: "2px",
    paddingInline: "10px",
    minWidth: 0,
    width: "100%",
  },
});

/** Search rows and the text they answer. */
interface IssueSearchResult {
  query: string;
  rows: LocalRow[];
}

/**
 * Full-text search of the replica's issues (every warm team), debounced. `null` while the text is
 * blank. The search runs again after each sync, so a team lost on the server vanishes from the
 * results too, and an answer that comes back after a newer search started is dropped. While a newer
 * search is pending, it keeps returning the previous text's rows, so a filtered list does not flash.
 */
export function useIssueSearch(text: string): LocalRow[] | null {
  const needle = text.trim();
  const result = useIssueSearchResult(needle);
  return needle === "" ? null : (result?.rows ?? null);
}

/**
 * The same search, but `null` until the rows answer the text as typed now: a row the user can run
 * (the command menu's Enter) must never belong to an earlier query.
 */
export function useCurrentIssueSearch(text: string): LocalRow[] | null {
  const needle = text.trim();
  const result = useIssueSearchResult(needle);
  return result !== null && result.query === needle ? result.rows : null;
}

function useIssueSearchResult(needle: string): IssueSearchResult | null {
  const { store } = useSyncEngine();
  const issues = useReplicaRows("issues");
  // The store matches identifiers through the workspace row's prefix, which can sync late.
  const workspaces = useReplicaRows("workspaces");
  const [settled, setSettled] = useState(needle);
  const [found, setFound] = useState<IssueSearchResult | null>(null);

  useEffect(() => {
    if (needle === "") {
      setSettled("");
      return;
    }
    const timer = setTimeout(() => setSettled(needle), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [needle]);

  const active = needle === "" ? "" : settled;
  useEffect(() => {
    if (active === "") {
      setFound(null);
      return;
    }
    let current = true;
    store
      .searchIssues(active)
      // A failed read must not leave the screen waiting for an answer that never comes.
      .catch(() => [] as LocalRow[])
      .then((rows) => {
        if (current) setFound({ query: active, rows });
      });
    return () => {
      current = false;
    };
  }, [store, active, issues, workspaces]);

  return needle === "" ? null : found;
}

/**
 * The header search box. `Esc` clears it. `autoFocus` takes focus when it turns true (or when the
 * box mounts with it true), then reports through `onAutoFocused`, so a new tab opened from the
 * keyboard lands the member in the search.
 */
export function SearchField({
  value,
  onChange,
  autoFocus = false,
  onAutoFocused,
}: {
  value: string;
  onChange(next: string): void;
  autoFocus?: boolean;
  onAutoFocused?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const reported = useRef(onAutoFocused);
  reported.current = onAutoFocused;
  useEffect(() => {
    if (!autoFocus) return;
    input.current?.focus();
    reported.current?.();
  }, [autoFocus]);
  return (
    <input
      ref={input}
      type="search"
      aria-label="Search issues"
      placeholder="Search issues"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (isPlainEscape(event) && value !== "") {
          event.stopPropagation();
          onChange("");
        }
      }}
      {...stylex.props(styles.field)}
    />
  );
}
