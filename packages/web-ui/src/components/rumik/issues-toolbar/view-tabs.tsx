import * as stylex from "@stylexjs/stylex";
import { Lock, Plus, Users } from "lucide-react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  row: { alignItems: "center", display: "flex", gap: "2px", minWidth: 0 },
  tab: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: "12.5px",
    gap: "5px",
    height: "24px",
    paddingInline: "9px",
  },
  tabOn: { backgroundColor: v5Accent.accSoft, color: v5Accent.acc, fontWeight: 500 },
  count: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
  lock: { color: v5.dink },
  shared: { color: v5.ink3 },
  add: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink3,
    cursor: { ":disabled": "default", default: "pointer" },
    display: "inline-flex",
    height: "24px",
    justifyContent: "center",
    opacity: { ":disabled": 0.5, default: 1 },
    width: "24px",
  },
});

export type ViewTabPreset = { id: string; label: string };
export type ViewTabSaved = {
  id: string;
  label: string;
  newer: boolean;
  /** Personal (private) or shared with the team; defaults to personal when omitted. */
  scope?: "personal" | "team";
  readOnly?: boolean;
};

export type ViewTabsProps = {
  presets: readonly ViewTabPreset[];
  views: readonly ViewTabSaved[];
  /** Live counts by tab id; a tab without an entry (or with `null`) shows no count. */
  counts?: Readonly<Record<string, number | null | undefined>>;
  /** A preset id or a saved view's id. */
  selectedId: string;
  onSelect(id: string): void;
  /** The `+` after the tabs: forks the current filters into a new view. Omit to hide it. */
  onAdd?(): void;
  addDisabled?: boolean;
};

/** The saved-view tabs of a team's issues page: presets, then saved views, then `+`. */
export function ViewTabs({
  presets,
  views,
  counts = {},
  selectedId,
  onSelect,
  onAdd,
  addDisabled = false,
}: ViewTabsProps) {
  const tab = (id: string, label: string, scope: "personal" | "team", kind: "preset" | "saved") => {
    const selected = id === selectedId;
    const count = counts[id];
    const isPrivate = scope === "personal";
    const shared = kind === "saved" && scope === "team";
    return (
      <button
        key={id}
        type="button"
        aria-pressed={selected}
        data-private={isPrivate ? "" : undefined}
        data-shared={shared ? "" : undefined}
        data-scope={scope}
        title={
          isPrivate ? `${label} (private)` : shared ? `${label} (shared with team)` : undefined
        }
        onClick={() => onSelect(id)}
        {...stylex.props(styles.tab, selected && styles.tabOn)}
      >
        {isPrivate ? (
          <Lock size={11} aria-hidden {...stylex.props(styles.lock)} />
        ) : shared ? (
          <Users size={11} aria-hidden {...stylex.props(styles.shared)} />
        ) : null}
        <span>{label}</span>
        {typeof count === "number" ? <span {...stylex.props(styles.count)}>{count}</span> : null}
      </button>
    );
  };
  return (
    <div role="group" aria-label="Views" {...stylex.props(styles.row)}>
      {presets.map((preset) =>
        tab(
          preset.id,
          preset.label,
          preset.id === "my-active-work" ? "personal" : "team",
          "preset",
        ),
      )}
      {views.map((view) =>
        tab(
          view.id,
          view.label,
          view.scope ?? (view.readOnly === true ? "team" : "personal"),
          "saved",
        ),
      )}
      {onAdd ? (
        <button
          type="button"
          aria-label="New view from the current filters"
          title="New view from the current filters"
          disabled={addDisabled}
          onClick={onAdd}
          {...stylex.props(styles.add)}
        >
          <Plus size={13} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
