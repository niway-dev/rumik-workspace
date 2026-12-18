import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";

const styles = stylex.create({
  row: { alignItems: "center", display: "flex", flexShrink: 0, gap: "6px", whiteSpace: "nowrap" },
  notice: { color: v5.ink2, fontSize: "12px", margin: 0 },
  error: { color: v5.danger, fontSize: "12px", margin: 0 },
});

export type ViewActionsView = { id: string; label: string; newer: boolean; readOnly?: boolean };

export type ViewActionsProps = {
  views: readonly ViewActionsView[];
  selectedId: string;
  /** The member's scope is downloaded: saving is possible. */
  ready: boolean;
  /** The filters or display on screen are not what any listed view already is. */
  canSave: boolean;
  /** Filters or display were edited since the selection was opened: offers Reset. */
  dirty: boolean;
  onReset(): void;
  onSave(name: string): Promise<void>;
  onRename(id: string, name: string): Promise<void>;
  onArchive(id: string): Promise<void>;
};

/** `rename` keeps the id of the view it was opened for: the selection can move while it is open. */
type Mode =
  | { kind: "idle" }
  | { kind: "save" }
  | { kind: "rename"; id: string }
  | { kind: "archive" };

/**
 * What the member does to the view on screen: reset unsaved edits, save them as a view, rename,
 * or archive. Only the forms are inline; the view list is `ViewTabs`.
 */
export function ViewActions({
  views,
  selectedId,
  ready,
  canSave,
  dirty,
  onReset,
  onSave,
  onRename,
  onArchive,
}: ViewActionsProps) {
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
    if (mode.kind === "save") void run(() => onSave(cleaned));
    else if (mode.kind === "rename") void run(() => onRename(mode.id, cleaned));
  };

  if (mode.kind === "save" || mode.kind === "rename") {
    return (
      <div {...stylex.props(styles.row)}>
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
        {error ? (
          <p role="alert" {...stylex.props(styles.error)}>
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  if (mode.kind === "archive" && selectedView) {
    return (
      <div {...stylex.props(styles.row)}>
        <span {...stylex.props(styles.notice)}>Archive “{selectedView.label}”?</span>
        <Button
          size="sm"
          variant="destructive"
          onClick={() => void run(() => onArchive(selectedView.id))}
        >
          Confirm archive
        </Button>
        <Button size="sm" variant="outline" onClick={close}>
          Cancel
        </Button>
      </div>
    );
  }

  return (
    <div {...stylex.props(styles.row)}>
      {selectedView?.newer ? (
        <p role="status" {...stylex.props(styles.notice)}>
          Made by a newer version of Rumik: no issues, read-only. You can archive it.
        </p>
      ) : null}
      {dirty ? (
        <Button size="sm" variant="ghost" onClick={onReset}>
          Reset
        </Button>
      ) : null}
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
          variant="ghost"
          disabled={!ready}
          onClick={() => {
            setName(selectedView.label);
            setMode({ kind: "rename", id: selectedView.id });
          }}
        >
          Rename
        </Button>
      ) : null}
      {editable ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={!ready}
          onClick={() => setMode({ kind: "archive" })}
        >
          Archive
        </Button>
      ) : null}
    </div>
  );
}
