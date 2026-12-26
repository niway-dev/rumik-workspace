import * as stylex from "@stylexjs/stylex";
import { SlidersHorizontal } from "lucide-react";
import { useRef, useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";
import { useUiCopy } from "../../../lib/copy/context";
import { isPlainEnter, useKeyboardLayer } from "../../../hooks/use-keyboard-layer";
import { ViewVisibilityChoice, type ViewVisibility } from "./view-visibility";

const styles = stylex.create({
  trigger: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: "transparent",
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: typeScale.small,
    gap: "6px",
    height: "24px",
    paddingInline: "8px",
  },
  triggerOpen: { borderColor: v5.line },
  popup: { padding: "0", width: "264px" },
  body: { display: "flex", flexDirection: "column", padding: "4px" },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
    paddingBlock: "5px",
    paddingInline: "4px",
  },
  sectionLabel: {
    color: v5.ink3,
    fontSize: typeScale.caption,
    fontWeight: 500,
    letterSpacing: "0.04em",
    paddingBlock: "4px 2px",
    paddingInline: "4px",
    textTransform: "uppercase",
  },
  option: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    height: "28px",
    justifyContent: "space-between",
    paddingInline: "8px",
    textAlign: "start",
    width: "100%",
  },
  optionOn: { backgroundColor: v5Accent.accSoft, color: v5Accent.acc, fontWeight: 500 },
  check: { color: v5Accent.acc, fontSize: typeScale.small },
  separator: { backgroundColor: v5.line, height: "1px", marginBlock: "3px" },
  actions: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingBlock: "5px",
    paddingInline: "4px",
  },
  saveForm: { display: "flex", flexDirection: "column", gap: "6px" },
  row: { alignItems: "center", display: "flex", gap: "6px" },
  error: { color: v5.danger, fontSize: typeScale.small, margin: 0 },
  full: { width: "100%" },
});

/** The grouping values a team view can show, with the labels the menu uses. */
export const GROUP_BY_LABELS: Readonly<Record<string, string>> = {
  status: "Status",
  assignee: "Assignee",
  priority: "Priority",
  project: "Project",
  none: "No grouping",
};

/** The ordering values a team view can show, with the labels the menu uses. */
export const ORDER_BY_LABELS: Readonly<Record<string, string>> = {
  manual: "Manual",
  priority: "Priority",
  dueDate: "Due date",
  updatedAt: "Last updated",
  createdAt: "Created",
};

export type DisplayMenuProps = {
  groupBy: string;
  orderBy: string;
  onChange(patch: { groupBy?: string; orderBy?: string }): void;
  /** The current selection is this team's default view. */
  isDefault?: boolean;
  onSetDefault?(): Promise<void>;
  onClearDefault?(): Promise<void>;
  /** Save the current draft back onto the editable saved view. */
  canSaveChanges?: boolean;
  onSaveChanges?(): Promise<void>;
  /** Save the current draft as a new view. */
  canSaveAsNew?: boolean;
  canShare?: boolean;
  onSaveAsNew?(name: string, visibility?: ViewVisibility): Promise<void>;
};

/**
 * The `Display` popover: how the rows are grouped and ordered, the team's default view, and the
 * save actions while the screen's draft differs from the stored view. Board layout stays on the
 * layout toggle and only the view's `groupBy`/`orderBy` are edited here.
 */
export function DisplayMenu({
  groupBy,
  orderBy,
  onChange,
  isDefault = false,
  onSetDefault,
  onClearDefault,
  canSaveChanges = false,
  onSaveChanges,
  canSaveAsNew = false,
  canShare = false,
  onSaveAsNew,
}: DisplayMenuProps) {
  const copy = useUiCopy().issues.toolbar;
  const groupLabels: Record<string, string> = copy.groupBy;
  const orderLabels: Record<string, string> = copy.orderBy;
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"idle" | "save">("idle");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState<ViewVisibility>("personal");
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setOpen(false);
    setMode("idle");
    setBusy(false);
    setName("");
    setError(null);
  };
  const run = async (action: () => Promise<void>) => {
    try {
      setBusy(true);
      setError(null);
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : copy.failed);
    } finally {
      setBusy(false);
    }
  };
  const cancelSave = () => {
    setMode("idle");
    setName("");
    setError(null);
  };
  const body = useRef<HTMLDivElement>(null);
  const saveLayer = useKeyboardLayer<HTMLDivElement>({
    open: open && mode === "save",
    onEscape: cancelSave,
    returnFocus: () => body.current?.querySelector<HTMLElement>("[data-save-as-new]"),
  });
  const submitName = () => {
    if (busy) return;
    const cleaned = name.trim();
    if (cleaned === "") {
      setError(copy.nameRequired);
      return;
    }
    if (!onSaveAsNew) return;
    void run(async () => {
      if (canShare) await onSaveAsNew(cleaned, visibility);
      else await onSaveAsNew(cleaned);
      setName("");
      setMode("idle");
    });
  };

  const hasDefaultAction =
    (isDefault && onClearDefault !== undefined) || (!isDefault && onSetDefault !== undefined);
  const hasSaveActions =
    (canSaveChanges && onSaveChanges !== undefined) || (canSaveAsNew && onSaveAsNew !== undefined);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
        else setOpen(true);
      }}
    >
      <PopoverTrigger
        aria-label={copy.display}
        title={copy.viewSettings}
        {...stylex.props(styles.trigger, open && styles.triggerOpen)}
      >
        <SlidersHorizontal size={12} aria-hidden />
        <span>{copy.display}</span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        aria-label={copy.viewSettings}
        style={styles.popup}
      >
        <div ref={body} {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.section)}>
            <span {...stylex.props(styles.sectionLabel)}>{copy.grouping}</span>
            <div role="radiogroup" aria-label={copy.grouping}>
              {Object.entries(GROUP_BY_LABELS).map(([value, label]) => {
                const on = groupBy === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => onChange({ groupBy: value })}
                    {...stylex.props(styles.option, on && styles.optionOn)}
                  >
                    <span>{groupLabels[value] ?? label}</span>
                    {on ? <span {...stylex.props(styles.check)}>✓</span> : null}
                  </button>
                );
              })}
            </div>
          </div>
          <div {...stylex.props(styles.separator)} />
          <div {...stylex.props(styles.section)}>
            <span {...stylex.props(styles.sectionLabel)}>{copy.ordering}</span>
            <div role="radiogroup" aria-label={copy.ordering}>
              {Object.entries(ORDER_BY_LABELS).map(([value, label]) => {
                const on = orderBy === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => onChange({ orderBy: value })}
                    {...stylex.props(styles.option, on && styles.optionOn)}
                  >
                    <span>{orderLabels[value] ?? label}</span>
                    {on ? <span {...stylex.props(styles.check)}>✓</span> : null}
                  </button>
                );
              })}
            </div>
          </div>
          {hasDefaultAction ? (
            <>
              <div {...stylex.props(styles.separator)} />
              <div {...stylex.props(styles.actions)}>
                {isDefault && onClearDefault ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run(onClearDefault)}
                    style={styles.full}
                  >
                    {copy.clearDefault}
                  </Button>
                ) : onSetDefault ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run(onSetDefault)}
                    style={styles.full}
                  >
                    {copy.setDefault}
                  </Button>
                ) : null}
              </div>
            </>
          ) : null}
          {hasSaveActions ? (
            <>
              <div {...stylex.props(styles.separator)} />
              <div {...stylex.props(styles.actions)}>
                {canSaveChanges && onSaveChanges ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run(onSaveChanges)}
                    style={styles.full}
                  >
                    {copy.saveChanges}
                  </Button>
                ) : null}
                {canSaveAsNew && onSaveAsNew && mode === "idle" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setName("");
                      setVisibility("personal");
                      setError(null);
                      setMode("save");
                    }}
                    style={styles.full}
                    data-save-as-new=""
                  >
                    {copy.saveAsNew}
                  </Button>
                ) : null}
                {mode === "save" && canSaveAsNew && onSaveAsNew ? (
                  <div
                    role="group"
                    aria-label={copy.saveAsNew}
                    {...saveLayer}
                    {...stylex.props(styles.saveForm)}
                  >
                    <Input
                      aria-label={copy.newViewName}
                      maxLength={80}
                      autoFocus
                      placeholder={copy.viewName}
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      onKeyDown={(event) => {
                        if (isPlainEnter(event)) submitName();
                      }}
                    />
                    {canShare ? (
                      <ViewVisibilityChoice value={visibility} onChange={setVisibility} />
                    ) : null}
                    <div {...stylex.props(styles.row)}>
                      <Button size="sm" disabled={busy} onClick={submitName}>
                        {copy.save}
                      </Button>
                      <Button size="sm" variant="outline" disabled={busy} onClick={cancelSave}>
                        {copy.cancel}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
          {error ? (
            <p role="alert" {...stylex.props(styles.error)}>
              {error}
            </p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
