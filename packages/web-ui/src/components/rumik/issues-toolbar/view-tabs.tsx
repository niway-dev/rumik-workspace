import * as stylex from "@stylexjs/stylex";
import { Lock, Plus, Users } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useUiCopy, useUiLocale } from "../../../lib/copy/context";

const FADE = "24px";
// Tab border and side padding plus 1px; see the view-tabs decision in docs/features/web-ui-and-tokens.md.
const EDGE_SLOP = 12;

const styles = stylex.create({
  row: {
    alignItems: "center",
    display: "flex",
    flex: "1 1 auto",
    gap: "6px",
    minWidth: 0,
  },
  track: {
    alignItems: "center",
    display: "flex",
    flex: "1 1 auto",
    gap: "6px",
    minWidth: 0,
    overflowX: "auto",
    overflowY: "hidden",
    overscrollBehaviorX: "contain",
    scrollbarWidth: "none",
    "::-webkit-scrollbar": { display: "none" },
  },
  tab: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line,
    borderRadius: radii.pill,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: { default: v5.ink2, ":hover": v5.ink },
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: typeScale.label,
    gap: "6px",
    height: "26px",
    paddingInline: "10px",
  },
  tabOn: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    boxShadow: v5.sheen,
    color: v5.ink,
  },
  count: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  lock: { color: v5.dink },
  shared: { color: v5.ink3 },
  add: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderColor: v5.line2,
    borderRadius: radii.pill,
    borderStyle: "dashed",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink3,
    cursor: { ":disabled": "default", default: "pointer" },
    display: "inline-flex",
    flexShrink: 0,
    height: "26px",
    justifyContent: "center",
    opacity: { ":disabled": 0.5, default: 1 },
    padding: 0,
    width: "26px",
  },
});

function edgeMask(left: boolean, right: boolean): string | undefined {
  if (left && right)
    return `linear-gradient(90deg, transparent 0, #000 ${FADE}, #000 calc(100% - ${FADE}), transparent 100%)`;
  if (right) return `linear-gradient(90deg, #000 calc(100% - ${FADE}), transparent 100%)`;
  if (left) return `linear-gradient(90deg, transparent 0, #000 ${FADE})`;
  return undefined;
}

export type ViewTabPreset = { id: string; label: string };
export type ViewTabSaved = {
  id: string;
  label: string;
  newer: boolean;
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
  const copy = useUiCopy().issues;
  const translate = useUiLocale() !== undefined;
  // The presets are named by the app, so another language reads them by id.
  const presetLabel = (preset: ViewTabPreset) => {
    if (!translate) return preset.label;
    if (preset.id === "agent-leases") return copy.readyForAgents;
    const names: Record<string, string> = copy.presets;
    return names[preset.id] ?? preset.label;
  };
  const trackRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const contentKey = JSON.stringify([presets, views, counts]);
  const hasAdd = onAdd !== undefined;

  useLayoutEffect(() => {
    const selected = trackRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (
      selected !== null &&
      selected !== undefined &&
      typeof selected.scrollIntoView === "function"
    )
      selected.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedId]);

  useLayoutEffect(() => {
    const track = trackRef.current;
    if (track === null) return;
    const update = () => {
      const frame = track.getBoundingClientRect();
      let left = false;
      let right = false;
      for (const child of track.children) {
        if (!(child instanceof HTMLElement)) continue;
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (rect.left < frame.left - EDGE_SLOP && rect.right > frame.left + 1) left = true;
        if (rect.right > frame.right + EDGE_SLOP && rect.left < frame.right - 1) right = true;
      }
      setEdges((now) => (now.left === left && now.right === right ? now : { left, right }));
    };
    update();
    track.addEventListener("scroll", update, { passive: true });
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver === "undefined") window.addEventListener("resize", update);
    else {
      observer = new ResizeObserver(update);
      observer.observe(track);
    }
    return () => {
      track.removeEventListener("scroll", update);
      if (observer === undefined) window.removeEventListener("resize", update);
      else observer.disconnect();
    };
  }, [contentKey, hasAdd, selectedId]);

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
          isPrivate
            ? copy.toolbar.privateView({ name: label })
            : shared
              ? copy.toolbar.sharedView({ name: label })
              : undefined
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
  const mask = edgeMask(edges.left, edges.right);
  return (
    <div role="group" aria-label={copy.toolbar.views} {...stylex.props(styles.row)}>
      <div
        ref={trackRef}
        data-view-tabs-track=""
        {...stylex.props(styles.track)}
        style={mask === undefined ? undefined : { maskImage: mask, WebkitMaskImage: mask }}
      >
        {presets.map((preset) =>
          tab(
            preset.id,
            presetLabel(preset),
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
      </div>
      {onAdd ? (
        <button
          type="button"
          aria-label={copy.toolbar.newFromFilters}
          title={copy.toolbar.newFromFilters}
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
