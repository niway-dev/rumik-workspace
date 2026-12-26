import * as stylex from "@stylexjs/stylex";
import { Pin } from "lucide-react";
import { useRef, useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { useUiCopy } from "../../../lib/copy/context";
import { isPlainEnter, useKeyboardLayer } from "../../../hooks/use-keyboard-layer";
import { ViewVisibilityChoice, type ViewVisibility } from "./view-visibility";

const styles = stylex.create({
  row: {
    alignItems: "center",
    display: "flex",
    flexShrink: 0,
    flexWrap: "wrap",
    gap: "6px",
    whiteSpace: "nowrap",
  },
  notice: { color: v5.ink2, fontSize: typeScale.small, margin: 0 },
  error: { color: v5.danger, fontSize: typeScale.small, margin: 0 },
  pinOn: { color: v5Accent.acc },
});

export type ViewActionsView = {
  id: string;
  label: string;
  newer: boolean;
  /** The server would refuse an edit or archive by this member. */
  readOnly?: boolean;
  /** Personal (private) or shared with the team. */
  scope?: "personal" | "team";
  /** The member created the view and may move it between personal and team scope. */
  canMove?: boolean;
};

export type ViewActionsProps = {
  views: readonly ViewActionsView[];
  selectedId: string;
  /** The member's scope is downloaded: saving is possible. */
  ready: boolean;
  /** The filters or display on screen are not what any listed view already is. */
  canSave: boolean;
  /** Filters or display were edited since the selection was opened: offers Reset. */
  dirty: boolean;
  /** The active view or preset is pinned to Home. */
  pinned?: boolean;
  /** The member can share the view with the current team. */
  canShare?: boolean;
  onReset(): void;
  onSave(name: string, visibility?: ViewVisibility): Promise<void>;
  onRename(id: string, name: string): Promise<void>;
  onArchive(id: string): Promise<void>;
  onTogglePin?(): Promise<void>;
  onShareWithTeam?(id: string): Promise<void>;
  onMakePersonal?(id: string): Promise<void>;
};

/** `rename` keeps the id of the view it was opened for: the selection can move while it is open. */
type Mode =
  | { kind: "idle" }
  | { kind: "save" }
  | { kind: "rename"; id: string }
  | { kind: "archive" };

/**
 * What the member does to the view on screen: reset unsaved edits, save them as a view, save them
 * back, rename, archive, pin, or move between personal and team scope. Only the forms are inline;
 * the view list is `ViewTabs`.
 */
export function ViewActions({
  views,
  selectedId,
  ready,
  canSave,
  dirty,
  pinned = false,
  canShare = false,
  onReset,
  onSave,
  onRename,
  onArchive,
  onTogglePin,
  onShareWithTeam,
  onMakePersonal,
}: ViewActionsProps) {
  const copy = useUiCopy().issues.toolbar;
  const [mode, setMode] = useState<Mode>({ kind: "idle" });
  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState<ViewVisibility>("personal");
  const [error, setError] = useState<string | null>(null);
  const selectedView = views.find((view) => view.id === selectedId);
  const editable = selectedView !== undefined && selectedView.readOnly !== true;

  const lastForm = useRef<"save" | "rename" | "archive">("save");
  if (mode.kind !== "idle") lastForm.current = mode.kind;
  const actions = useRef<HTMLDivElement>(null);
  const close = () => {
    setMode({ kind: "idle" });
    setName("");
    setError(null);
  };
  // A form takes the place of the buttons, so focus goes back to the button drawn again.
  const layer = useKeyboardLayer<HTMLDivElement>({
    open: mode.kind !== "idle",
    onEscape: close,
    returnFocus: () =>
      actions.current?.querySelector<HTMLElement>(`[data-view-action="${lastForm.current}"]`) ??
      actions.current?.querySelector<HTMLElement>("button:not(:disabled)"),
  });
  const run = async (action: () => Promise<void>) => {
    try {
      await action();
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : copy.failed);
    }
  };
  const runInline = async (action: () => Promise<void>) => {
    try {
      setError(null);
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : copy.failed);
    }
  };
  const submitName = () => {
    const cleaned = name.trim();
    if (cleaned === "") {
      setError(copy.nameRequired);
      return;
    }
    setError(null);
    if (mode.kind === "save") {
      void run(() => (canShare ? onSave(cleaned, visibility) : onSave(cleaned)));
    } else if (mode.kind === "rename") {
      void run(() => onRename(mode.id, cleaned));
    }
  };

  if (mode.kind === "save" || mode.kind === "rename") {
    return (
      <div
        role="group"
        aria-label={mode.kind === "save" ? copy.saveView : copy.renameView}
        {...layer}
        {...stylex.props(styles.row)}
      >
        <Input
          aria-label={copy.viewName}
          maxLength={80}
          value={name}
          autoFocus
          placeholder={copy.viewName}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (isPlainEnter(event)) submitName();
          }}
        />
        {mode.kind === "save" && canShare ? (
          <ViewVisibilityChoice value={visibility} onChange={setVisibility} />
        ) : null}
        <Button size="sm" onClick={submitName}>
          {copy.save}
        </Button>
        <Button size="sm" variant="outline" onClick={close}>
          {copy.cancel}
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
      <div role="group" aria-label={copy.archiveView} {...layer} {...stylex.props(styles.row)}>
        <span {...stylex.props(styles.notice)}>
          {copy.archiveAsk({ name: selectedView.label })}
        </span>
        <Button
          size="sm"
          variant="destructive"
          onClick={() => void run(() => onArchive(selectedView.id))}
        >
          {copy.confirmArchive}
        </Button>
        <Button size="sm" variant="outline" data-layer-focus onClick={close}>
          {copy.cancel}
        </Button>
        {error ? (
          <p role="alert" {...stylex.props(styles.error)}>
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  const canShareWithTeam =
    selectedView !== undefined &&
    selectedView.canMove === true &&
    selectedView.scope !== "team" &&
    canShare &&
    onShareWithTeam !== undefined;
  const canMakePersonal =
    selectedView !== undefined &&
    selectedView.canMove === true &&
    selectedView.scope === "team" &&
    onMakePersonal !== undefined;

  return (
    <div ref={actions} {...stylex.props(styles.row)}>
      {selectedView?.newer ? (
        <p role="status" {...stylex.props(styles.notice)}>
          {copy.newerView}
        </p>
      ) : null}
      {onTogglePin ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={!ready}
          aria-pressed={pinned}
          title={pinned ? copy.unpinFromHome : copy.pinToHome}
          onClick={() => void runInline(onTogglePin)}
        >
          <Pin size={12} aria-hidden {...stylex.props(pinned && styles.pinOn)} />
          {pinned ? copy.unpin : copy.pin}
        </Button>
      ) : null}
      {dirty ? (
        <Button size="sm" variant="ghost" onClick={onReset}>
          {copy.reset}
        </Button>
      ) : null}
      {canSave && !selectedView?.newer ? (
        <Button
          size="sm"
          variant="outline"
          disabled={!ready}
          data-view-action="save"
          onClick={() => {
            setName("");
            setVisibility(canShare && selectedView?.scope === "team" ? "team" : "personal");
            setError(null);
            setMode({ kind: "save" });
          }}
        >
          {copy.saveAsView}
        </Button>
      ) : null}
      {canShareWithTeam ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={!ready}
          onClick={() => {
            if (selectedView && onShareWithTeam) {
              void runInline(() => onShareWithTeam(selectedView.id));
            }
          }}
        >
          {copy.shareWithTeam}
        </Button>
      ) : null}
      {canMakePersonal ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={!ready}
          onClick={() => {
            if (selectedView && onMakePersonal) {
              void runInline(() => onMakePersonal(selectedView.id));
            }
          }}
        >
          {copy.makePersonal}
        </Button>
      ) : null}
      {editable && !selectedView.newer ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={!ready}
          data-view-action="rename"
          onClick={() => {
            setName(selectedView.label);
            setError(null);
            setMode({ kind: "rename", id: selectedView.id });
          }}
        >
          {copy.rename}
        </Button>
      ) : null}
      {editable ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={!ready}
          data-view-action="archive"
          onClick={() => setMode({ kind: "archive" })}
        >
          {copy.archive}
        </Button>
      ) : null}
      {error ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
