/**
 * The reusable picker of the Docs editor: a grouped, keyboard-agnostic listbox with loading, empty
 * and error states. It knows nothing about Tiptap, so the `/` menu, the `@` and `[[` document
 * picker and a future `#` tag list all render through it, and so can a dialog.
 *
 * The owner of the picker drives the active option (arrow keys live in the editor, which keeps
 * focus), so every row is `role="option"` and the owner points `aria-activedescendant` at
 * `optionDomId(listboxId, activeId)`.
 */
import * as stylex from "@stylexjs/stylex";
import { useEffect, type ReactNode } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  list: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    margin: 0,
    outline: "none",
    padding: "4px",
  },
  groupLabel: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.08em",
    padding: "8px 8px 4px",
    textTransform: "uppercase",
  },
  option: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderRadius: radii.chip,
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontSize: typeScale.ui,
    gap: "10px",
    minHeight: "34px",
    padding: "5px 8px",
  },
  active: { backgroundColor: v5.hov },
  disabled: { color: v5.ink3, cursor: "not-allowed" },
  icon: {
    alignItems: "center",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    height: "20px",
    justifyContent: "center",
    width: "20px",
  },
  text: { display: "flex", flex: 1, flexDirection: "column", minWidth: 0 },
  label: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  description: {
    color: v5.ink3,
    fontSize: typeScale.small,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  meta: {
    color: v5.ink3,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
  },
  notice: { color: v5.ink2, fontSize: typeScale.label, margin: 0, padding: "10px 12px" },
  error: { color: v5.danger },
});

export type PickerOptionPreview = {
  title: string;
  description?: string;
  syntax?: string;
};

/** One row. `id` is stable for the thing (a command id, a document key), never the label. */
export type PickerOption = {
  id: string;
  label: string;
  description?: string;
  /** Rows with the same `group` are shown under one heading, in order of first appearance. */
  group?: string;
  /** Right-aligned secondary text: a shortcut, a key, a scope. */
  meta?: string;
  icon?: ReactNode;
  disabled?: boolean;
  /** Optional example shown beside the menu when viewport space permits. */
  preview?: PickerOptionPreview;
};

export type PickerStatus = "ready" | "loading" | "empty" | "error";

export type PickerMessages = {
  loading: string;
  empty: string;
  error: string;
  /** Spoken when results arrive. */
  results: (count: number) => string;
};

export const DEFAULT_PICKER_MESSAGES: PickerMessages = {
  loading: "Loading…",
  empty: "No results",
  error: "Could not load results",
  results: (count) => (count === 1 ? "1 result" : `${count} results`),
};

/** The DOM id of an option: stable, so `aria-activedescendant` can point at it. */
export function optionDomId(listboxId: string, optionId: string): string {
  return `${listboxId}-opt-${optionId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/** Groups in order of first appearance, each keeping its rows' order. */
export function groupOptions(
  options: readonly PickerOption[],
): { group: string | null; options: PickerOption[] }[] {
  const groups: { group: string | null; options: PickerOption[] }[] = [];
  for (const option of options) {
    const key = option.group ?? null;
    let bucket = groups.find((entry) => entry.group === key);
    if (!bucket) {
      bucket = { group: key, options: [] };
      groups.push(bucket);
    }
    bucket.options.push(option);
  }
  return groups;
}

/** Options in the order they are shown, so arrow keys follow what the eye sees. */
export function orderByGroup(options: readonly PickerOption[]): PickerOption[] {
  return groupOptions(options).flatMap((entry) => entry.options);
}

export type EditorPickerProps = {
  /** Id of the listbox element; also the prefix of every option id. */
  id: string;
  /** Accessible name of the list, e.g. "Commands". */
  label: string;
  options: readonly PickerOption[];
  status: PickerStatus;
  activeId: string | null;
  onActiveChange(id: string): void;
  onSelect(option: PickerOption): void;
  messages?: PickerMessages;
  /** Display names for `option.group`. A missing key shows the group id as it is. */
  groupLabels?: Record<string, string>;
};

/**
 * Renders the options in groups, or the loading, empty or error notice. Clicking a row selects it;
 * pointer movement (not the mere arrival of the pointer under a scrolling list) makes it active.
 * The active row scrolls into view.
 */
export function EditorPicker({
  id,
  label,
  options,
  status,
  activeId,
  onActiveChange,
  onSelect,
  messages = DEFAULT_PICKER_MESSAGES,
  groupLabels,
}: EditorPickerProps) {
  useEffect(() => {
    if (activeId === null) return;
    document.getElementById(optionDomId(id, activeId))?.scrollIntoView?.({ block: "nearest" });
  }, [id, activeId]);

  if (status === "loading")
    return (
      <p {...stylex.props(styles.notice)} aria-hidden="true">
        {messages.loading}
      </p>
    );
  if (status === "error")
    return (
      <p {...stylex.props(styles.notice, styles.error)} aria-hidden="true">
        {messages.error}
      </p>
    );
  if (status === "empty" || options.length === 0) {
    return (
      <p {...stylex.props(styles.notice)} aria-hidden="true">
        {messages.empty}
      </p>
    );
  }

  return (
    <div id={id} role="listbox" aria-label={label} {...stylex.props(styles.list)}>
      {groupOptions(options).map(({ group, options: rows }) => {
        const headingId = `${id}-group-${group ?? "none"}`;
        const rowsView = rows.map((option) => {
          const active = option.id === activeId;
          return (
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- the editor drives the list.
            <div
              key={option.id}
              id={optionDomId(id, option.id)}
              role="option"
              aria-selected={active}
              aria-disabled={option.disabled || undefined}
              data-active={active || undefined}
              onMouseMove={() => !option.disabled && !active && onActiveChange(option.id)}
              onClick={() => !option.disabled && onSelect(option)}
              {...stylex.props(
                styles.option,
                active && styles.active,
                option.disabled && styles.disabled,
              )}
            >
              {option.icon ? (
                <span aria-hidden="true" {...stylex.props(styles.icon)}>
                  {option.icon}
                </span>
              ) : null}
              <span {...stylex.props(styles.text)}>
                <span {...stylex.props(styles.label)}>{option.label}</span>
                {option.description ? (
                  <span {...stylex.props(styles.description)}>{option.description}</span>
                ) : null}
              </span>
              {option.meta ? <span {...stylex.props(styles.meta)}>{option.meta}</span> : null}
            </div>
          );
        });
        if (group === null) return rowsView;
        return (
          <div key={group} role="group" aria-labelledby={headingId}>
            <div id={headingId} {...stylex.props(styles.groupLabel)}>
              {groupLabels?.[group] ?? group}
            </div>
            {rowsView}
          </div>
        );
      })}
    </div>
  );
}
