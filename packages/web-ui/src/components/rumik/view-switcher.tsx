import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column", gap: "8px" },
  row: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "6px" },
  pill: {
    backgroundColor: { default: "transparent", ":hover": v5.line },
    borderColor: v5.line,
    borderRadius: "999px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12px",
    paddingBlock: "3px",
    paddingInline: "10px",
  },
  pillOn: { backgroundColor: v5.line, fontWeight: 600 },
  divider: { backgroundColor: v5.line, height: "16px", width: "1px" },
  notice: { color: v5.ink2, fontSize: "12px", margin: 0 },
  error: { color: v5.danger, fontSize: "12px", margin: 0 },
});

export type ViewSwitcherItem = { id: string; label: string };
export type SavedViewSwitcherItem = ViewSwitcherItem & {
  /** Made by a newer version: listed so it can be archived, never opened or edited. */
  newer: boolean;
  /** A view the member may not edit here (a team's shared view): no rename, no archive. */
  readOnly?: boolean;
};

export type ViewSwitcherProps = {
  presets: readonly ViewSwitcherItem[];
  views: readonly SavedViewSwitcherItem[];
  /** A preset id or a saved view's id. */
  selectedId: string;
  /** The member's scope is downloaded: saving is possible. */
  ready: boolean;
  /** The filters on screen are not what any listed view already is. */
  canSave: boolean;
  onSelect(id: string): void;
  onSave(name: string): Promise<void>;
  onRename(id: string, name: string): Promise<void>;
  onArchive(id: string): Promise<void>;
};

type Mode = { kind: "idle" } | { kind: "save" } | { kind: "rename" } | { kind: "archive" };

/** The team screen's views: built-in presets, then the member's saved views, with save, rename and archive. */
export function ViewSwitcher(props: ViewSwitcherProps) {
  const { presets, views, selectedId, ready, canSave } = props;
  const [mode, setMode] = useState<Mode>({ kind: "idle" });
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const selectedView = views.find((view) => view.id === selectedId);
  const editable = selectedView !== undefined && selectedView.readOnly !== true;

  const close = () => {
    setMode({ kind: "idle" });
    setName("");
    setError(null);
  };
  const run = async (action: () => Promise<void>) => {
    try {
      await action();
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Something went wrong.");
    }
  };
  const submitName = () => {
    const cleaned = name.trim();
    if (cleaned === "") {
      setError("Give the view a name.");
      return;
    }
    setError(null);
    if (mode.kind === "save") void run(() => props.onSave(cleaned));
    else if (mode.kind === "rename" && selectedView)
      void run(() => props.onRename(selectedView.id, cleaned));
  };
  const select = (id: string) => {
    close();
    props.onSelect(id);
  };

  return (
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.row)} role="toolbar" aria-label="Views">
        {presets.map((preset) => (
          <button
            key={preset.id}
            type="button"
            aria-pressed={preset.id === selectedId}
            onClick={() => select(preset.id)}
            {...stylex.props(styles.pill, preset.id === selectedId && styles.pillOn)}
          >
            {preset.label}
          </button>
        ))}
        {views.length > 0 ? <span aria-hidden {...stylex.props(styles.divider)} /> : null}
        {views.map((view) => (
          <button
            key={view.id}
            type="button"
            aria-pressed={view.id === selectedId}
            onClick={() => select(view.id)}
            {...stylex.props(styles.pill, view.id === selectedId && styles.pillOn)}
          >
            {view.label}
          </button>
        ))}
      </div>

      {selectedView?.newer ? (
        <p role="status" {...stylex.props(styles.notice)}>
          This view was made by a newer version of Rumik. It shows no issues and cannot be edited;
          you can archive it.
        </p>
      ) : null}

      <div {...stylex.props(styles.row)}>
        {mode.kind === "save" || mode.kind === "rename" ? (
          <>
            <Input
              aria-label="View name"
              maxLength={80}
              value={name}
              autoFocus
              placeholder="View name"
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") submitName();
                if (event.key === "Escape") close();
              }}
            />
            <Button size="sm" onClick={submitName}>
              Save
            </Button>
            <Button size="sm" variant="outline" onClick={close}>
              Cancel
            </Button>
          </>
        ) : mode.kind === "archive" && selectedView ? (
          <>
            <span {...stylex.props(styles.notice)}>Archive “{selectedView.label}”?</span>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => void run(() => props.onArchive(selectedView.id))}
            >
              Confirm archive
            </Button>
            <Button size="sm" variant="outline" onClick={close}>
              Cancel
            </Button>
          </>
        ) : (
          <>
            {canSave && !selectedView?.newer ? (
              <Button
                size="sm"
                variant="outline"
                disabled={!ready}
                onClick={() => {
                  setName("");
                  setMode({ kind: "save" });
                }}
              >
                Save as view
              </Button>
            ) : null}
            {editable && !selectedView.newer ? (
              <Button
                size="sm"
                variant="outline"
                disabled={!ready}
                onClick={() => {
                  setName(selectedView.label);
                  setMode({ kind: "rename" });
                }}
              >
                Rename
              </Button>
            ) : null}
            {editable ? (
              <Button
                size="sm"
                variant="outline"
                disabled={!ready}
                onClick={() => setMode({ kind: "archive" })}
              >
                Archive
              </Button>
            ) : null}
          </>
        )}
      </div>
      {error ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
